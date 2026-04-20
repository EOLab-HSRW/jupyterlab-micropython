import { Message } from '@lumino/messaging';
import { Widget } from '@lumino/widgets';

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

import { terminalIcon } from '@jupyterlab/ui-components';

import type {
  IMicroPythonRunResult,
  IMicroPythonSerialManager
} from './tokens';

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

type PendingOutput =
  | { kind: 'write'; text: string }
  | { kind: 'writeln'; text: string };

export class MicroPythonTerminalWidget extends Widget {
  private _manager: IMicroPythonSerialManager;
  private _term: Terminal;
  private _fitAddon: FitAddon;
  private _decoder: TextDecoder;
  private _terminalHost: HTMLDivElement;
  private _statusNode: HTMLSpanElement;
  private _messageNode: HTMLSpanElement;
  private _baudInput: HTMLInputElement;
  private _requestButton: HTMLButtonElement;
  private _connectButton: HTMLButtonElement;
  private _disconnectButton: HTMLButtonElement;
  private _clearButton: HTMLButtonElement;
  private _stopButton: HTMLButtonElement;
  private _opened = false;
  private _resizeObserver: ResizeObserver | null = null;
  private _lastStatus: string;
  private _pendingOutput: PendingOutput[] = [];

  constructor(manager: IMicroPythonSerialManager) {
    super();

    this._manager = manager;
    this._fitAddon = new FitAddon();
    this._decoder = new TextDecoder();
    this._lastStatus = manager.state.status;

    this.id = 'jupyterlab-micropython:terminal-content';
    this.title.label = 'MicroPython Terminal';
    this.title.caption = 'MicroPython Terminal';
    this.title.icon = terminalIcon;

    this.addClass('jp-MicroPythonTerminal');

    this._term = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontSize: 13,
      scrollback: 5000,
      theme: {
        background: 'transparent'
      }
    });
    this._term.loadAddon(this._fitAddon);

    const root = document.createElement('div');
    root.className = 'jp-MicroPythonTerminal-root';

    const toolbar = document.createElement('div');
    toolbar.className = 'jp-MicroPythonTerminal-toolbar';

    const leadingGroup = document.createElement('div');
    leadingGroup.className = 'jp-MicroPythonTerminal-leadingGroup';

    const identityGroup = document.createElement('div');
    identityGroup.className = 'jp-MicroPythonTerminal-identity';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'jp-MicroPythonTerminal-titleGroup';

    const titleLabel = document.createElement('span');
    titleLabel.className = 'jp-MicroPythonTerminal-title';
    titleLabel.textContent = 'MicroPython REPL';

    const subtitleLabel = document.createElement('span');
    subtitleLabel.className = 'jp-MicroPythonTerminal-subtitle';
    subtitleLabel.textContent =
      'Shared serial session with device output and interactive input.';

    titleGroup.appendChild(titleLabel);
    titleGroup.appendChild(subtitleLabel);

    this._statusNode = document.createElement('span');
    this._statusNode.className = 'jp-MicroPythonTerminal-statusValue';
    this._statusNode.textContent = manager.state.status;

    identityGroup.appendChild(titleGroup);
    identityGroup.appendChild(this._statusNode);

    leadingGroup.appendChild(identityGroup);

    const controlsGroup = document.createElement('div');
    controlsGroup.className = 'jp-MicroPythonTerminal-controls';

    const baudGroup = document.createElement('div');
    baudGroup.className = 'jp-MicroPythonTerminal-baudGroup';

    const baudLabel = document.createElement('label');
    baudLabel.className = 'jp-MicroPythonTerminal-toolbarLabel';
    baudLabel.textContent = 'Baud';

    this._baudInput = document.createElement('input');
    this._baudInput.className = 'jp-MicroPythonTerminal-baudInput';
    this._baudInput.type = 'number';
    this._baudInput.min = '1';
    this._baudInput.step = '1';
    this._baudInput.value = String(manager.state.baudRate ?? 115200);

    baudGroup.appendChild(baudLabel);
    baudGroup.appendChild(this._baudInput);

    const connectionButtons = document.createElement('div');
    connectionButtons.className = 'jp-MicroPythonTerminal-buttonGroup';

    this._requestButton = this._makeButton('Request port');
    this._connectButton = this._makeButton('Connect', 'primary');
    this._disconnectButton = this._makeButton('Disconnect', 'secondary');

    connectionButtons.appendChild(this._requestButton);
    connectionButtons.appendChild(this._connectButton);
    connectionButtons.appendChild(this._disconnectButton);

    const sessionButtons = document.createElement('div');
    sessionButtons.className = 'jp-MicroPythonTerminal-buttonGroup';

    this._stopButton = this._makeButton('Stop', 'secondary');
    this._clearButton = this._makeButton('Clear', 'secondary');

    sessionButtons.appendChild(this._stopButton);
    sessionButtons.appendChild(this._clearButton);

    controlsGroup.appendChild(baudGroup);
    controlsGroup.appendChild(connectionButtons);
    controlsGroup.appendChild(sessionButtons);

    toolbar.appendChild(leadingGroup);
    toolbar.appendChild(controlsGroup);

    this._terminalHost = document.createElement('div');
    this._terminalHost.className = 'jp-MicroPythonTerminal-host';

    const footer = document.createElement('div');
    footer.className = 'jp-MicroPythonTerminal-footer';

    this._messageNode = document.createElement('span');
    this._messageNode.className = 'jp-MicroPythonTerminal-message';
    this._messageNode.textContent =
      'Open a serial connection, then interact with the MicroPython REPL here.';

    footer.appendChild(this._messageNode);

    root.appendChild(toolbar);
    root.appendChild(this._terminalHost);
    root.appendChild(footer);

    this.node.appendChild(root);

    this._requestButton.onclick = () => {
      void this._handleRequestPort();
    };

    this._connectButton.onclick = () => {
      void this._handleConnect();
    };

    this._disconnectButton.onclick = () => {
      void this._handleDisconnect();
    };

    this._clearButton.onclick = () => {
      this._term.clear();
    };

    this._stopButton.onclick = () => {
      void this._handleStop();
    };

    this._term.onData(data => {
      void this._manager.write(data).catch(error => {
        this._setMessage(`Write failed: ${toErrorMessage(error)}`, true);
        this.writeln(`[write failed: ${toErrorMessage(error)}]`);
      });
    });

    this._manager.dataReceived.connect(this._onDataReceived, this);
    this._manager.stateChanged.connect(this._onStateChanged, this);

    this._renderState();
  }

  write(text: string): void {
    if (this._opened) {
      this._term.write(text);
      return;
    }

    this._pendingOutput.push({ kind: 'write', text });
  }

  writeln(text: string): void {
    if (this._opened) {
      this._term.writeln(text);
      return;
    }

    this._pendingOutput.push({ kind: 'writeln', text });
  }

  showRunResult(title: string, result: IMicroPythonRunResult): void {
    this.writeln('');
    this.writeln(`=== ${title} ===`);

    if (result.stdout) {
      this.write(result.stdout);
      if (!result.stdout.endsWith('\n') && !result.stdout.endsWith('\r')) {
        this.writeln('');
      }
    }

    if (result.stderr) {
      this.writeln('[stderr]');
      this.write(result.stderr);
      if (!result.stderr.endsWith('\n') && !result.stderr.endsWith('\r')) {
        this.writeln('');
      }
    }

    this.writeln('=== done ===');
    this.writeln('');
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }

    this._manager.dataReceived.disconnect(this._onDataReceived, this);
    this._manager.stateChanged.disconnect(this._onStateChanged, this);

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    this._term.dispose();

    super.dispose();
  }

  protected onAfterAttach(msg: Message): void {
    super.onAfterAttach(msg);

    if (!this._opened) {
      this._term.open(this._terminalHost);
      this._opened = true;
      this._term.focus();
      this._writeBanner();
      this._flushPendingOutput();
    }

    this._installResizeHandling();
    this._fit();
  }

  protected onBeforeDetach(msg: Message): void {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    super.onBeforeDetach(msg);
  }

  protected onActivateRequest(msg: Message): void {
    super.onActivateRequest(msg);
    this._term.focus();
    this._fit();
  }

  protected onUpdateRequest(msg: Message): void {
    super.onUpdateRequest(msg);
    this._fit();
  }

  private _onDataReceived(
    _sender: IMicroPythonSerialManager,
    data: Uint8Array
  ): void {
    const text = this._decoder.decode(data, { stream: true });
    this.write(text);
  }

  private _onStateChanged(): void {
    const state = this._manager.state;

    if (state.status !== this._lastStatus) {
      if (state.status === 'connected') {
        this.writeln(`[connected at ${state.baudRate ?? 115200} baud]`);
      } else if (this._lastStatus === 'connected') {
        this.writeln('[serial connection closed]');
      } else if (state.status === 'authorized') {
        this.writeln('[port selected]');
      } else if (state.status === 'error' && state.lastError) {
        this.writeln(`[error: ${state.lastError}]`);
      }
    }

    this._lastStatus = state.status;
    this._renderState();
  }

  private async _handleRequestPort(): Promise<void> {
    this._setMessage('');

    try {
      await this._manager.requestPort();
      this._setMessage('Port selected.');
    } catch (error) {
      const message = toErrorMessage(error);
      this._setMessage(message, true);
      this.writeln(`[request port failed: ${message}]`);
    }
  }

  private async _handleConnect(): Promise<void> {
    this._setMessage('');

    try {
      const baudRate = Number(this._baudInput.value) || 115200;
      await this._manager.connect({ baudRate });
      this._term.focus();
      this._fit();
      this._setMessage('Connected.');
    } catch (error) {
      const message = toErrorMessage(error);
      this._setMessage(message, true);
      this.writeln(`[connect failed: ${message}]`);
    }
  }

  private async _handleDisconnect(): Promise<void> {
    this._setMessage('');

    try {
      await this._manager.disconnect();
      this._setMessage('Disconnected.');
    } catch (error) {
      const message = toErrorMessage(error);
      this._setMessage(message, true);
      this.writeln(`[disconnect failed: ${message}]`);
    }
  }

  private async _handleStop(): Promise<void> {
    this._setMessage('');

    try {
      await this._manager.interrupt();
      this._setMessage('Interrupted running code.');
      this.writeln('[interrupted]');
    } catch (error) {
      const message = toErrorMessage(error);
      this._setMessage(message, true);
      this.writeln(`[interrupt failed: ${message}]`);
    }
  }

  private _renderState(): void {
    const state = this._manager.state;
    const supported = state.supported;
    const connected = state.status === 'connected';
    const busy =
      state.status === 'connecting' || state.status === 'disconnecting';
    const hasPort = !!state.portInfo;
    const controlBusy = !!state.controlBusy;

    this._statusNode.textContent = controlBusy
      ? `${state.status} · busy`
      : state.status;
    this._statusNode.dataset.status = state.status;

    if (state.baudRate) {
      this._baudInput.value = String(state.baudRate);
    }

    this._baudInput.disabled = !supported || busy || connected || controlBusy;
    this._requestButton.disabled = !supported || busy || controlBusy;
    this._connectButton.disabled =
      !supported || busy || connected || !hasPort || controlBusy;
    this._disconnectButton.disabled =
      !supported || busy || !connected || controlBusy;
    this._stopButton.disabled = !supported || busy || !connected || controlBusy;
    this._clearButton.disabled = controlBusy;

    this._term.options.disableStdin = !connected || controlBusy;
  }

  private _writeBanner(): void {
    const state = this._manager.state;

    this._term.writeln('MicroPython Terminal');
    this._term.writeln('--------------------');

    if (!state.supported) {
      this._term.writeln(
        'Web Serial is not available in this browser or context.'
      );
      return;
    }

    if (state.status === 'connected') {
      this._term.writeln(
        `Attached to shared serial connection at ${state.baudRate ?? 115200} baud.`
      );
    } else if (state.portInfo) {
      this._term.writeln('A serial port is selected. Press Connect to attach.');
    } else {
      this._term.writeln(
        'No serial port selected. Press Request port, then Connect.'
      );
    }

    this._term.writeln('');
  }

  private _flushPendingOutput(): void {
    const pending = this._pendingOutput.slice();
    this._pendingOutput = [];

    for (const item of pending) {
      if (item.kind === 'write') {
        this._term.write(item.text);
      } else {
        this._term.writeln(item.text);
      }
    }
  }

  private _installResizeHandling(): void {
    if (this._resizeObserver || typeof ResizeObserver === 'undefined') {
      return;
    }

    this._resizeObserver = new ResizeObserver(() => {
      this._fit();
    });
    this._resizeObserver.observe(this._terminalHost);
  }

  private _fit(): void {
    if (!this._opened) {
      return;
    }

    requestAnimationFrame(() => {
      try {
        this._fitAddon.fit();
      } catch {
        // ignore fit timing issues during layout changes
      }
    });
  }

  private _setMessage(message: string, isError = false): void {
    this._messageNode.textContent = message;
    this._messageNode.dataset.severity = isError ? 'error' : 'info';
  }

  private _makeButton(
    label: string,
    variant: 'default' | 'primary' | 'secondary' = 'default'
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.className =
      'jp-mod-styled jp-MicroPythonTerminal-button jp-Button' +
      (variant === 'primary'
        ? ' jp-mod-accept'
        : variant === 'secondary'
          ? ' jp-MicroPythonTerminal-button-secondary'
          : '');
    button.type = 'button';
    button.textContent = label;
    return button;
  }
}
