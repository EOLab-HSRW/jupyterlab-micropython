import { Signal } from '@lumino/signaling';
import type {
  IMicroPythonDeviceEntry,
  IMicroPythonFilesystemUsage,
  IMicroPythonRunResult,
  IMicroPythonSerialManager,
  IMicroPythonSerialState,
  ISerialPortInfo
} from './tokens';

interface IWebSerialPort {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): ISerialPortInfo;
}

interface IWebSerial {
  getPorts(): Promise<IWebSerialPort[]>;
  requestPort(options?: {
    filters?: ISerialPortInfo[];
  }): Promise<IWebSerialPort>;
}

interface IControlCapture {
  buffer: Uint8Array;
}

function getWebSerial(): IWebSerial | null {
  if (typeof navigator === 'undefined') {
    return null;
  }

  const nav = navigator as Navigator & { serial?: IWebSerial };
  return nav.serial ?? null;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function findSubarray(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.length === 0) {
    return 0;
  }

  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        continue outer;
      }
    }
    return i;
  }

  return -1;
}

function normalizeRemotePath(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!normalized || normalized === '.') {
    return '/';
  }
  return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

function remoteDirname(path: string): string {
  const normalized = normalizeRemotePath(path);
  const parts = normalized.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join('/')}` : '/';
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.trim();
  if (!normalized) {
    return new Uint8Array(0);
  }

  const bytes = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < normalized.length; i += 2) {
    bytes[i / 2] = Number.parseInt(normalized.slice(i, i + 2), 16);
  }
  return bytes;
}

export class MicroPythonSerialManager implements IMicroPythonSerialManager {
  readonly ready = Promise.resolve();

  private _state: IMicroPythonSerialState;
  private _stateChanged = new Signal<this, IMicroPythonSerialState>(this);
  private _dataReceived = new Signal<this, Uint8Array>(this);

  private _port: IWebSerialPort | null = null;
  private _reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private _readLoop: Promise<void> | null = null;
  private _keepReading = false;

  private _controlCapture: IControlCapture | null = null;
  private _controlCaptureError: Error | null = null;
  private _controlWaiters: Array<() => void> = [];

  constructor() {
    const supported = getWebSerial() !== null;

    this._state = {
      supported,
      status: supported ? 'idle' : 'unsupported',
      baudRate: 115200,
      controlBusy: false
    };
  }

  get state(): IMicroPythonSerialState {
    return this._state;
  }

  get stateChanged() {
    return this._stateChanged;
  }

  get dataReceived() {
    return this._dataReceived;
  }

  async getAuthorizedPorts(): Promise<ISerialPortInfo[]> {
    const serial = getWebSerial();
    if (!serial) {
      return [];
    }

    const ports = await serial.getPorts();
    return ports.map(port => this._getPortInfo(port));
  }

  async requestPort(options?: { filters?: ISerialPortInfo[] }): Promise<void> {
    const serial = getWebSerial();
    if (!serial) {
      throw new Error('Web Serial API is not available in this browser.');
    }

    const port = await serial.requestPort({
      filters: options?.filters ?? []
    });

    this._port = port;

    this._setState({
      status: 'authorized',
      portInfo: this._getPortInfo(port),
      storage: undefined,
      lastError: undefined
    });
  }

  async connect(options?: { baudRate?: number }): Promise<void> {
    if (!this._port) {
      throw new Error(
        'No serial port selected. Call requestPort() from a user gesture first.'
      );
    }

    if (
      this._state.status === 'connecting' ||
      this._state.status === 'connected'
    ) {
      return;
    }

    const baudRate = options?.baudRate ?? this._state.baudRate ?? 115200;

    this._setState({
      status: 'connecting',
      baudRate,
      lastError: undefined
    });

    try {
      await this._port.open({ baudRate });

      this._setState({
        status: 'connected',
        baudRate,
        portInfo: this._getPortInfo(this._port)
      });

      this._resumeReadLoop();
    } catch (error) {
      this._keepReading = false;
      this._readLoop = null;

      this._setState({
        status: 'error',
        lastError: toErrorMessage(error)
      });
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (!this._port) {
      return;
    }

    if (this._state.status === 'disconnecting') {
      return;
    }

    this._setState({
      status: 'disconnecting',
      controlBusy: false,
      lastError: undefined
    });

    this._failControlCapture(new Error('Serial connection closed.'));

    const port = this._port;
    const reader = this._reader;
    const readLoop = this._readLoop;

    this._keepReading = false;

    try {
      if (reader) {
        await reader.cancel();
      }
    } catch {
      // ignore cancellation errors during disconnect
    }

    try {
      if (readLoop) {
        await readLoop;
      }
    } catch {
      // ignore read loop shutdown errors
    }

    try {
      await port.close();
    } finally {
      this._reader = null;
      this._readLoop = null;
      this._controlCapture = null;
      this._controlCaptureError = null;
      this._notifyControlWaiters();

      this._setState({
        status: 'authorized',
        controlBusy: false,
        storage: undefined,
        lastError: undefined
      });
    }
  }

  async write(data: string | Uint8Array): Promise<void> {
    if (this._state.controlBusy) {
      throw new Error('A control operation is in progress.');
    }

    const chunk =
      typeof data === 'string' ? new TextEncoder().encode(data) : data;

    await this._writePort(chunk);
  }

  async queryFilesystemUsage(options?: {
    path?: string;
  }): Promise<IMicroPythonFilesystemUsage> {
    const path = normalizeRemotePath(options?.path ?? '/');

    const command = [
      'import os',
      `_s = os.statvfs(${JSON.stringify(path)})`,
      'print("%d,%d,%d" % (_s[1], _s[2], _s[3]))'
    ].join('\n');

    const { stdout, stderr } = await this._execControl(command, 5000);

    if (stderr.trim()) {
      throw new Error(stderr.trim());
    }

    const line =
      stdout
        .trim()
        .split(/\r?\n/)
        .filter(part => part.trim().length > 0)
        .pop() ?? '';

    const parts = line.split(',');

    if (parts.length !== 3) {
      throw new Error(`Unexpected filesystem response: ${line}`);
    }

    const blockSize = Number.parseInt(parts[0], 10);
    const totalBlocks = Number.parseInt(parts[1], 10);
    const freeBlocks = Number.parseInt(parts[2], 10);

    if (
      Number.isNaN(blockSize) ||
      Number.isNaN(totalBlocks) ||
      Number.isNaN(freeBlocks)
    ) {
      throw new Error(`Could not parse filesystem response: ${line}`);
    }

    const totalBytes = blockSize * totalBlocks;
    const freeBytes = blockSize * freeBlocks;
    const usedBytes = totalBytes - freeBytes;

    const usage: IMicroPythonFilesystemUsage = {
      path,
      blockSize,
      totalBytes,
      usedBytes,
      freeBytes
    };

    this._setState({
      storage: usage,
      lastError: undefined
    });

    return usage;
  }

  private async _delay(ms: number): Promise<void> {
  await new Promise<void>(resolve => {
    window.setTimeout(resolve, ms);
  });
}

private _ensureConnectedForDirectControl(): void {
  if (!this._port) {
    throw new Error('No serial port selected.');
  }

  if (this._state.status !== 'connected') {
    throw new Error('Serial port is not connected.');
  }

  if (this._state.controlBusy) {
    throw new Error('A control operation is in progress.');
  }
}

async interrupt(): Promise<void> {
  this._ensureConnectedForDirectControl();

  await this._writePort(new Uint8Array([0x03, 0x03]));
  await this._delay(120);
}

async softReset(): Promise<void> {
  this._ensureConnectedForDirectControl();

  await this._writePort(new Uint8Array([0x03]));
  await this._delay(50);
  await this._writePort(new Uint8Array([0x04]));
  await this._delay(300);
}

  async devicePathExists(path: string): Promise<boolean> {
  const remotePath = normalizeRemotePath(path);

  const command = [
    'import os',
    'try:',
    `    os.stat(${JSON.stringify(remotePath)})`,
    '    print("1")',
    'except OSError:',
    '    print("0")'
  ].join('\n');

  const { stdout, stderr } = await this._execControl(command, 5000);

  if (stderr.trim()) {
    throw new Error(stderr.trim());
  }

  const line =
    stdout
      .trim()
      .split(/\r?\n/)
      .filter(part => part.trim().length > 0)
      .pop() ?? '';

  return line.trim() === '1';
}

async runCode(
  code: string,
  options?: { filename?: string; timeoutMs?: number; interruptFirst?: boolean }
): Promise<IMicroPythonRunResult> {
  const timeoutMs = options?.timeoutMs ?? 30000;
  const interruptFirst = options?.interruptFirst ?? true;

  if (interruptFirst) {
    try {
      await this.interrupt();
    } catch {
      // Best effort. _execControl() will still try to take control via raw REPL.
    }
  }

  return this._execControl(code, timeoutMs);
}


  async listDeviceEntries(path = '/'): Promise<IMicroPythonDeviceEntry[]> {
    const root = normalizeRemotePath(path);

    const command = [
      'import os',
      `ROOT = ${JSON.stringify(root)}`,
      'def _join(a, b):',
      "    if a == '/':",
      "        return '/' + b",
      "    return a.rstrip('/') + '/' + b",
      'def _iterdir(path):',
      '    try:',
      '        for entry in os.ilistdir(path):',
      '            name = entry[0]',
      '            mode = entry[1]',
      '            yield name, mode',
      '    except AttributeError:',
      '        for name in os.listdir(path):',
      '            full = _join(path, name)',
      '            try:',
      '                mode = os.stat(full)[0]',
      '            except OSError:',
      '                mode = 0',
      '            yield name, mode',
      'def _walk(path):',
      '    for name, mode in _iterdir(path):',
      '        if not isinstance(name, str):',
      '            try:',
      '                name = name.decode()',
      '            except Exception:',
      '                name = str(name)',
      '        full = _join(path, name)',
      '        is_dir = (mode & 0x4000) != 0',
      '        if is_dir:',
      '            print("D\\t%s\\t0" % full)',
      '            _walk(full)',
      '        else:',
      '            try:',
      '                size = os.stat(full)[6]',
      '            except Exception:',
      '                size = -1',
      '            print("F\\t%s\\t%d" % (full, size))',
      '_walk(ROOT)'
    ].join('\n');

    const { stdout, stderr } = await this._execControl(command, 10000);

    if (stderr.trim()) {
      throw new Error(stderr.trim());
    }

    const entries: IMicroPythonDeviceEntry[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        continue;
      }

      const [kindText, pathText, sizeText] = line.split('\t');
      if (!kindText || !pathText) {
        continue;
      }

      entries.push({
        kind: kindText === 'D' ? 'directory' : 'file',
        path: normalizeRemotePath(pathText),
        size: Number.parseInt(sizeText ?? '0', 10) || 0
      });
    }

    return entries;
  }

  async readDeviceFile(path: string): Promise<Uint8Array> {
    const remotePath = normalizeRemotePath(path);

    const command = [
      'try:',
      '    import ubinascii as _binascii',
      'except ImportError:',
      '    import binascii as _binascii',
      `with open(${JSON.stringify(remotePath)}, 'rb') as _f:`,
      '    while True:',
      '        _chunk = _f.read(64)',
      '        if not _chunk:',
      '            break',
      '        print(_binascii.hexlify(_chunk).decode())'
    ].join('\n');

    const { stdout, stderr } = await this._execControl(command, 20000);

    if (stderr.trim()) {
      throw new Error(stderr.trim());
    }

    const hex = stdout.replace(/\s+/g, '');
    return hexToBytes(hex);
  }

  async writeDeviceFile(path: string, data: Uint8Array): Promise<void> {
    const remotePath = normalizeRemotePath(path);
    await this._ensureRemoteDirectory(remoteDirname(remotePath));

    await this._execControl(
      `open(${JSON.stringify(remotePath)}, 'wb').close()`,
      5000
    );

    const chunkSize = 512;
    for (let offset = 0; offset < data.length; offset += chunkSize) {
      const chunk = data.subarray(offset, offset + chunkSize);
      const hex = bytesToHex(chunk);

      const command = [
        'try:',
        '    import ubinascii as _binascii',
        'except ImportError:',
        '    import binascii as _binascii',
        `with open(${JSON.stringify(remotePath)}, 'ab') as _f:`,
        `    _f.write(_binascii.unhexlify(${JSON.stringify(hex)}))`
      ].join('\n');

      await this._execControl(command, 10000);
    }
  }

  private async _ensureRemoteDirectory(path: string): Promise<void> {
    const normalized = normalizeRemotePath(path);
    if (normalized === '/') {
      return;
    }

    const segments = normalized.split('/').filter(Boolean);
    const commands = ['import os', "current = ''"];

    for (const segment of segments) {
      commands.push(`current = current + '/' + ${JSON.stringify(segment)}`);
      commands.push('try:');
      commands.push('    os.mkdir(current)');
      commands.push('except OSError:');
      commands.push('    pass');
    }

    await this._execControl(commands.join('\n'), 5000);
  }

  private async _execControl(
    command: string,
    timeoutMs: number
  ): Promise<{ stdout: string; stderr: string }> {
    if (!this._port) {
      throw new Error('No serial port selected.');
    }

    if (this._state.status !== 'connected') {
      throw new Error('Serial port is not connected.');
    }

    if (this._state.controlBusy) {
      throw new Error('Another control operation is already in progress.');
    }

    this._beginControlCapture();

    this._setState({
      controlBusy: true,
      lastError: undefined
    });

    try {
      await this._enterRawRepl();
      const result = await this._execInRawRepl(command, timeoutMs);

      try {
        await this._writePort(new Uint8Array([0x02]));
      } catch {
        // ignore best-effort exit failure
      }

      return result;
    } catch (error) {
      this._setState({
        lastError: toErrorMessage(error)
      });

      try {
        await this._writePort(new Uint8Array([0x03, 0x02]));
      } catch {
        // ignore best-effort recovery failure
      }

      throw error;
    } finally {
      this._endControlCapture();

      this._setState({
        controlBusy: false
      });
    }
  }

  private async _enterRawRepl(): Promise<void> {
    await this._writePort(new Uint8Array([0x0d, 0x03, 0x03, 0x01]));
    await this._waitForControlUntilText(
      'raw REPL; CTRL-B to exit\r\n>',
      4000
    );
  }

  private async _execInRawRepl(
    command: string,
    timeoutMs: number
  ): Promise<{ stdout: string; stderr: string }> {
    await this._writePort(new TextEncoder().encode(command));
    await this._writePort(new Uint8Array([0x04]));

    const ack = new TextDecoder().decode(
      await this._waitForControlExactly(2, 2000)
    );

    if (ack !== 'OK') {
      throw new Error(
        `Unexpected raw REPL acknowledgement: ${JSON.stringify(ack)}`
      );
    }

    const stdoutBytes = await this._waitForControlUntilBytes(
      new Uint8Array([0x04]),
      timeoutMs
    );
    const stderrBytes = await this._waitForControlUntilBytes(
      new Uint8Array([0x04]),
      timeoutMs
    );

    const decoder = new TextDecoder();
    const stdout = decoder.decode(stdoutBytes.slice(0, -1));
    const stderr = decoder.decode(stderrBytes.slice(0, -1));

    return { stdout, stderr };
  }

  private _resumeReadLoop(): void {
    if (!this._port || this._state.status !== 'connected' || this._readLoop) {
      return;
    }

    this._keepReading = true;
    this._readLoop = this._startReadLoop(this._port);
  }

  private async _startReadLoop(port: IWebSerialPort): Promise<void> {
    if (!port.readable) {
      return;
    }

    const reader = port.readable.getReader();
    this._reader = reader;

    try {
      while (this._keepReading) {
        const { value, done } = await reader.read();

        if (done) {
          break;
        }

        if (!value || value.length === 0) {
          continue;
        }

        if (this._controlCapture) {
          this._appendControlData(value);
        } else {
          this._dataReceived.emit(value);
        }
      }
    } catch (error) {
      this._failControlCapture(
        error instanceof Error ? error : new Error(String(error))
      );

      if (this._keepReading) {
        this._setState({
          status: 'error',
          controlBusy: false,
          lastError: toErrorMessage(error)
        });
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore release errors during teardown
      }

      if (this._reader === reader) {
        this._reader = null;
      }

      if (this._readLoop) {
        this._readLoop = null;
      }
    }
  }

  private async _writePort(data: Uint8Array): Promise<void> {
    if (!this._port || !this._port.writable) {
      throw new Error('Serial port is not open.');
    }

    const writer = this._port.writable.getWriter();

    try {
      await writer.write(data);
    } finally {
      writer.releaseLock();
    }
  }

  private _beginControlCapture(): void {
    if (this._controlCapture) {
      throw new Error('A control capture is already active.');
    }

    this._controlCapture = {
      buffer: new Uint8Array(0)
    };
    this._controlCaptureError = null;
    this._notifyControlWaiters();
  }

  private _endControlCapture(): void {
    this._controlCapture = null;
    this._controlCaptureError = null;
    this._notifyControlWaiters();
  }

  private _failControlCapture(error: Error): void {
    this._controlCapture = null;
    this._controlCaptureError = error;
    this._notifyControlWaiters();
  }

  private _appendControlData(value: Uint8Array): void {
    if (!this._controlCapture) {
      return;
    }

    this._controlCapture.buffer = concatBytes(this._controlCapture.buffer, value);
    this._notifyControlWaiters();
  }

  private _notifyControlWaiters(): void {
    const waiters = this._controlWaiters.slice();
    this._controlWaiters = [];

    for (const waiter of waiters) {
      waiter();
    }
  }

  private async _waitForControlChange(timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        this._controlWaiters = this._controlWaiters.filter(
          waiter => waiter !== onChange
        );
        reject(new Error('Timed out waiting for device response.'));
      }, timeoutMs);

      const onChange = () => {
        window.clearTimeout(timeoutId);
        resolve();
      };

      this._controlWaiters.push(onChange);
    });
  }

  private async _waitForControlExactly(
    count: number,
    timeoutMs: number
  ): Promise<Uint8Array> {
    return this._waitForControlMatch(buffer => {
      if (buffer.length < count) {
        return null;
      }

      return {
        value: buffer.slice(0, count),
        rest: buffer.slice(count)
      };
    }, timeoutMs);
  }

  private async _waitForControlUntilBytes(
    ending: Uint8Array,
    timeoutMs: number
  ): Promise<Uint8Array> {
    return this._waitForControlMatch(buffer => {
      const index = findSubarray(buffer, ending);
      if (index === -1) {
        return null;
      }

      const end = index + ending.length;
      return {
        value: buffer.slice(0, end),
        rest: buffer.slice(end)
      };
    }, timeoutMs);
  }

  private async _waitForControlUntilText(
    ending: string,
    timeoutMs: number
  ): Promise<string> {
    const data = await this._waitForControlUntilBytes(
      new TextEncoder().encode(ending),
      timeoutMs
    );

    return new TextDecoder().decode(data);
  }

  private async _waitForControlMatch<T>(
    extractor: (
      buffer: Uint8Array
    ) => { value: T; rest: Uint8Array } | null,
    timeoutMs: number
  ): Promise<T> {
    const started = Date.now();

    while (true) {
      if (this._controlCaptureError) {
        throw this._controlCaptureError;
      }

      const capture = this._controlCapture;
      if (!capture) {
        throw new Error('No active control capture.');
      }

      const match = extractor(capture.buffer);
      if (match) {
        capture.buffer = match.rest;
        return match.value;
      }

      const elapsed = Date.now() - started;
      const remaining = timeoutMs - elapsed;
      if (remaining <= 0) {
        throw new Error('Timed out waiting for device response.');
      }

      await this._waitForControlChange(remaining);
    }
  }

  private _getPortInfo(port: IWebSerialPort): ISerialPortInfo {
    return port.getInfo?.() ?? {};
  }

  private _setState(patch: Partial<IMicroPythonSerialState>): void {
    this._state = {
      ...this._state,
      ...patch
    };
    this._stateChanged.emit(this._state);
  }
}