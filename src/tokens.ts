import { Token } from '@lumino/coreutils';
import type { ISignal } from '@lumino/signaling';

export type MicroPythonSerialStatus =
  | 'unsupported'
  | 'idle'
  | 'authorized'
  | 'connecting'
  | 'connected'
  | 'disconnecting'
  | 'error';

export interface ISerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

export interface IMicroPythonFilesystemUsage {
  path: string;
  blockSize: number;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
}

export interface IMicroPythonDeviceEntry {
  path: string;
  kind: 'file' | 'directory';
  size: number;
}

export interface IMicroPythonRunResult {
  stdout: string;
  stderr: string;
}

export interface IMicroPythonSerialState {
  supported: boolean;
  status: MicroPythonSerialStatus;
  baudRate?: number;
  portInfo?: ISerialPortInfo;
  lastError?: string;
  controlBusy?: boolean;
  storage?: IMicroPythonFilesystemUsage;
}

export interface IMicroPythonSerialManager {
  readonly state: IMicroPythonSerialState;
  readonly stateChanged: ISignal<this, IMicroPythonSerialState>;
  readonly dataReceived: ISignal<this, Uint8Array>;
  readonly ready: Promise<void>;

  getAuthorizedPorts(): Promise<ISerialPortInfo[]>;
  requestPort(options?: { filters?: ISerialPortInfo[] }): Promise<void>;
  connect(options?: { baudRate?: number }): Promise<void>;
  disconnect(): Promise<void>;
  write(data: string | Uint8Array): Promise<void>;

  interrupt(): Promise<void>;
  softReset(): Promise<void>;

  queryFilesystemUsage(options?: {
    path?: string;
  }): Promise<IMicroPythonFilesystemUsage>;

  runCode(
    code: string,
    options?: { filename?: string; timeoutMs?: number; interruptFirst?: boolean }
  ): Promise<IMicroPythonRunResult>;

  listDeviceEntries(path?: string): Promise<IMicroPythonDeviceEntry[]>;
  readDeviceFile(path: string): Promise<Uint8Array>;
  writeDeviceFile(path: string, data: Uint8Array): Promise<void>;
  devicePathExists(path: string): Promise<boolean>;
}

export interface IMicroPythonTerminalService {
  open(): void;
  activate(): void;
  write(text: string): void;
  writeln(text: string): void;
  showRunResult(title: string, result: IMicroPythonRunResult): void;
}

export const IMicroPythonSerialManager =
  new Token<IMicroPythonSerialManager>(
    'jupyterlab-micropython:IMicroPythonSerialManager'
  );

export const IMicroPythonTerminalService =
  new Token<IMicroPythonTerminalService>(
    'jupyterlab-micropython:IMicroPythonTerminalService'
  );