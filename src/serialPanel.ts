import { Widget } from '@lumino/widgets';
import { folderIcon } from '@jupyterlab/ui-components';
import { Contents } from '@jupyterlab/services';

import { microPythonIcon } from './icons';

import type {
  IMicroPythonSerialManager,
  IMicroPythonSerialState,
  IMicroPythonTerminalService,
  ISerialPortInfo
} from './tokens';
import {
  BOARD_WORKSPACE_ROOT,
  ensureBoardWorkspaceDirectory,
  ensureBoardWorkspaceRoot,
  writeBoardWorkspaceFile,
  collectBoardWorkspaceFiles
} from './boardWorkspace';

function formatPortInfo(info?: ISerialPortInfo): string {
  if (!info) {
    return 'No port selected';
  }

  const vendor =
    info.usbVendorId !== undefined
      ? `0x${info.usbVendorId.toString(16).padStart(4, '0')}`
      : 'unknown';

  const product =
    info.usbProductId !== undefined
      ? `0x${info.usbProductId.toString(16).padStart(4, '0')}`
      : 'unknown';

  return `VID ${vendor} / PID ${product}`;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) {
    return '—';
  }

  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const digits = unitIndex === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

function isBusy(status: IMicroPythonSerialState['status']): boolean {
  return status === 'connecting' || status === 'disconnecting';
}

function toRelativeBoardPath(remotePath: string): string {
  return remotePath.replace(/^\/+/, '');
}

export class MicroPythonSidebar extends Widget {
  private _manager: IMicroPythonSerialManager;
  private _contents: Contents.IManager;
  private _terminal: IMicroPythonTerminalService;
  private _lastStatus: IMicroPythonSerialState['status'];

  private _supportValue: HTMLSpanElement;
  private _statusValue: HTMLSpanElement;
  private _portValue: HTMLSpanElement;
  private _authorizedValue: HTMLSpanElement;
  private _flashUsedValue: HTMLSpanElement;
  private _flashTotalValue: HTMLSpanElement;
  private _workspaceValue: HTMLSpanElement;
  private _errorValue: HTMLSpanElement;
  private _messageValue: HTMLDivElement;
  private _headerStatus: HTMLSpanElement;
  private _baudInput: HTMLInputElement;
  private _refreshButton: HTMLButtonElement;
  private _refreshStorageButton: HTMLButtonElement;
  private _requestButton: HTMLButtonElement;
  private _connectButton: HTMLButtonElement;
  private _disconnectButton: HTMLButtonElement;
  private _pullButton: HTMLButtonElement;
  private _pushButton: HTMLButtonElement;

  constructor(
    manager: IMicroPythonSerialManager,
    contents: Contents.IManager,
    terminal: IMicroPythonTerminalService
  ) {
    super();

    this._manager = manager;
    this._contents = contents;
    this._terminal = terminal;
    this._lastStatus = manager.state.status;

    this.id = 'jupyterlab-micropython:sidebar';
    this.title.label = 'MicroPython';
    this.title.caption = 'MicroPython';
    this.title.icon = microPythonIcon;
    this.title.closable = false;

    this.addClass('jp-MicroPythonSidebar');

    const root = document.createElement('div');
    root.className = 'jp-MicroPythonSidebar-body';

    const hero = document.createElement('header');
    hero.className = 'jp-MicroPythonSidebar-hero';

    const heroCopy = document.createElement('div');
    heroCopy.className = 'jp-MicroPythonSidebar-heroCopy';

    const eyebrow = document.createElement('div');
    eyebrow.className = 'jp-MicroPythonSidebar-eyebrow';
    eyebrow.textContent = 'Device tools';

    const heading = document.createElement('h2');
    heading.className = 'jp-MicroPythonSidebar-title';
    heading.textContent = 'MicroPython';

    const subtitle = document.createElement('p');
    subtitle.className = 'jp-MicroPythonSidebar-subtitle';
    subtitle.textContent =
      'Connect a board, sync files, and manage the shared serial session.';

    heroCopy.appendChild(eyebrow);
    heroCopy.appendChild(heading);
    heroCopy.appendChild(subtitle);

    this._headerStatus = document.createElement('span');
    this._headerStatus.className =
      'jp-MicroPythonSidebar-statusChip jp-MicroPythonSidebar-statusChip-header';
    this._headerStatus.textContent = manager.state.status;

    hero.appendChild(heroCopy);
    hero.appendChild(this._headerStatus);

    const serialSection = document.createElement('section');
    serialSection.className = 'jp-MicroPythonSidebar-section';

    const serialTitle = document.createElement('h3');
    serialTitle.className = 'jp-MicroPythonSidebar-sectionTitle';
    serialTitle.textContent = 'Serial connection';

    const serialDescription = document.createElement('p');
    serialDescription.className = 'jp-MicroPythonSidebar-sectionDescription';
    serialDescription.textContent =
      'Use Web Serial to authorize a board and attach the terminal to the device REPL.';

    const serialGrid = document.createElement('div');
    serialGrid.className = 'jp-MicroPythonSidebar-grid';

    const supportRow = this._makeField('Web Serial');
    this._supportValue = supportRow.value;

    const statusRow = this._makeField('Status', true);
    this._statusValue = statusRow.value;

    const portRow = this._makeField('Selected port');
    this._portValue = portRow.value;

    const authorizedRow = this._makeField('Authorized ports');
    this._authorizedValue = authorizedRow.value;

    const flashUsedRow = this._makeField('Flash used');
    this._flashUsedValue = flashUsedRow.value;

    const flashTotalRow = this._makeField('Flash total');
    this._flashTotalValue = flashTotalRow.value;

    const errorRow = this._makeField('Last error');
    this._errorValue = errorRow.value;

    serialGrid.appendChild(supportRow.row);
    serialGrid.appendChild(statusRow.row);
    serialGrid.appendChild(portRow.row);
    serialGrid.appendChild(authorizedRow.row);
    serialGrid.appendChild(flashUsedRow.row);
    serialGrid.appendChild(flashTotalRow.row);
    serialGrid.appendChild(errorRow.row);

    const baudLabel = document.createElement('label');
    baudLabel.className = 'jp-MicroPythonSidebar-label';
    baudLabel.textContent = 'Baud rate';

    this._baudInput = document.createElement('input');
    this._baudInput.className = 'jp-MicroPythonSidebar-input';
    this._baudInput.type = 'number';
    this._baudInput.min = '1';
    this._baudInput.step = '1';
    this._baudInput.value = String(manager.state.baudRate ?? 115200);

    const baudWrapper = document.createElement('div');
    baudWrapper.className = 'jp-MicroPythonSidebar-control';
    baudWrapper.appendChild(baudLabel);
    baudWrapper.appendChild(this._baudInput);

    const serialButtons = document.createElement('div');
    serialButtons.className = 'jp-MicroPythonSidebar-buttons';

    this._refreshButton = this._makeButton('Refresh ports', 'secondary');
    this._requestButton = this._makeButton('Request port');
    this._connectButton = this._makeButton('Connect', 'primary');
    this._disconnectButton = this._makeButton('Disconnect', 'secondary');

    serialButtons.appendChild(this._refreshButton);
    serialButtons.appendChild(this._requestButton);
    serialButtons.appendChild(this._connectButton);
    serialButtons.appendChild(this._disconnectButton);

    const storageButtons = document.createElement('div');
    storageButtons.className = 'jp-MicroPythonSidebar-buttons jp-MicroPythonSidebar-buttons-single';

    this._refreshStorageButton = this._makeButton('Refresh flash', 'secondary');
    storageButtons.appendChild(this._refreshStorageButton);

    serialSection.appendChild(serialTitle);
    serialSection.appendChild(serialDescription);
    serialSection.appendChild(serialGrid);
    serialSection.appendChild(baudWrapper);
    serialSection.appendChild(serialButtons);
    serialSection.appendChild(storageButtons);

    const workspaceSection = document.createElement('section');
    workspaceSection.className = 'jp-MicroPythonSidebar-section';

    const workspaceTitle = document.createElement('h3');
    workspaceTitle.className = 'jp-MicroPythonSidebar-sectionTitle';
    workspaceTitle.textContent = 'Board workspace';

    const workspaceTitleRow = document.createElement('div');
    workspaceTitleRow.className = 'jp-MicroPythonSidebar-sectionTitleRow';
    folderIcon.element({
      container: workspaceTitleRow,
      height: '16px',
      width: '16px',
      marginRight: '6px'
    });
    workspaceTitleRow.appendChild(workspaceTitle);

    const workspaceDescription = document.createElement('p');
    workspaceDescription.className = 'jp-MicroPythonSidebar-sectionDescription';
    workspaceDescription.textContent =
      'Mirror the device file tree into the local board/ folder and push your edits back when ready.';

    const workspaceGrid = document.createElement('div');
    workspaceGrid.className = 'jp-MicroPythonSidebar-grid jp-MicroPythonSidebar-grid-compact';

    const workspaceRow = this._makeField('Workspace root');
    this._workspaceValue = workspaceRow.value;
    this._workspaceValue.textContent = `${BOARD_WORKSPACE_ROOT}/`;

    workspaceGrid.appendChild(workspaceRow.row);

    const workspaceHint = document.createElement('div');
    workspaceHint.className = 'jp-MicroPythonSidebar-hint';
    workspaceHint.textContent =
      'Pull copies files from the device into board/. Push copies files from board/ onto the device.';

    const workspaceButtons = document.createElement('div');
    workspaceButtons.className = 'jp-MicroPythonSidebar-buttons';

    this._pullButton = this._makeButton('Pull from board');
    this._pushButton = this._makeButton('Push to board', 'primary');

    workspaceButtons.appendChild(this._pullButton);
    workspaceButtons.appendChild(this._pushButton);

    workspaceSection.appendChild(workspaceTitleRow);
    workspaceSection.appendChild(workspaceDescription);
    workspaceSection.appendChild(workspaceGrid);
    workspaceSection.appendChild(workspaceHint);
    workspaceSection.appendChild(workspaceButtons);

    this._messageValue = document.createElement('div');
    this._messageValue.className = 'jp-MicroPythonSidebar-message';
    this._messageValue.textContent = 'Select a port to get started.';

    root.appendChild(hero);
    root.appendChild(serialSection);
    root.appendChild(workspaceSection);
    root.appendChild(this._messageValue);

    this.node.appendChild(root);

    this._refreshButton.onclick = () => {
      void this._refreshAuthorizedPorts();
    };

    this._refreshStorageButton.onclick = () => {
      void this._refreshFilesystemUsage();
    };

    this._requestButton.onclick = () => {
      void this._handleRequestPort();
    };

    this._connectButton.onclick = () => {
      void this._handleConnect();
    };

    this._disconnectButton.onclick = () => {
      void this._handleDisconnect();
    };

    this._pullButton.onclick = () => {
      void this._handlePullFromBoard();
    };

    this._pushButton.onclick = () => {
      void this._handlePushToBoard();
    };

    this._manager.stateChanged.connect(this._onStateChanged, this);

    void ensureBoardWorkspaceRoot(this._contents);
    void this._refreshAuthorizedPorts();
    this._renderState();
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }

    this._manager.stateChanged.disconnect(this._onStateChanged, this);
    super.dispose();
  }

  protected onAfterAttach(): void {
    void this._refreshAuthorizedPorts();
    this._renderState();
  }

  private _onStateChanged(): void {
    const nextStatus = this._manager.state.status;
    const previousStatus = this._lastStatus;

    this._lastStatus = nextStatus;
    this._renderState();

    if (nextStatus === 'connected' && previousStatus !== 'connected') {
      void this._refreshFilesystemUsage(true);
    }
  }

  private async _handleRequestPort(): Promise<void> {
    this._setMessage('');

    try {
      await this._manager.requestPort();
      await this._refreshAuthorizedPorts();
      this._setMessage('Port selected.');
    } catch (error) {
      this._setMessage(this._toErrorMessage(error), true);
    }
  }

  private async _handleConnect(): Promise<void> {
    this._setMessage('');

    try {
      const baudRate = Number(this._baudInput.value) || 115200;
      await this._manager.connect({ baudRate });
      this._setMessage('Connected.');
    } catch (error) {
      this._setMessage(this._toErrorMessage(error), true);
    }
  }

  private async _handleDisconnect(): Promise<void> {
    this._setMessage('');

    try {
      await this._manager.disconnect();
      this._setMessage('Disconnected.');
    } catch (error) {
      this._setMessage(this._toErrorMessage(error), true);
    }
  }

  private async _handlePullFromBoard(): Promise<void> {
    this._setMessage('Pulling files from board...');

    try {
      await ensureBoardWorkspaceRoot(this._contents);

      const entries = await this._manager.listDeviceEntries('/');
      const directories = entries.filter(entry => entry.kind === 'directory');
      const files = entries.filter(entry => entry.kind === 'file');

      for (const entry of directories) {
        await ensureBoardWorkspaceDirectory(
          this._contents,
          toRelativeBoardPath(entry.path)
        );
      }

      for (const entry of files) {
        const data = await this._manager.readDeviceFile(entry.path);
        await writeBoardWorkspaceFile(
          this._contents,
          toRelativeBoardPath(entry.path),
          data
        );
      }

      await this._refreshFilesystemUsage(true);

      const summary = `Pulled ${files.length} file(s) and ${directories.length} director${directories.length === 1 ? 'y' : 'ies'} into ${BOARD_WORKSPACE_ROOT}/.`;
      this._setMessage(summary);
      this._terminal.writeln(`[pull] ${summary}`);
    } catch (error) {
      const message = this._toErrorMessage(error);
      this._setMessage(message, true);
      this._terminal.writeln(`[pull] error: ${message}`);
    }
  }

  private async _handlePushToBoard(): Promise<void> {
    this._setMessage('Pushing files to board...');

    try {
      await ensureBoardWorkspaceRoot(this._contents);

      const files = await collectBoardWorkspaceFiles(
        this._contents,
        BOARD_WORKSPACE_ROOT
      );

      if (files.length === 0) {
        const summary = `No files found under ${BOARD_WORKSPACE_ROOT}/ to push.`;
        this._setMessage(summary);
        this._terminal.writeln(`[push] ${summary}`);
        return;
      }

      for (const file of files) {
        const remotePath = `/${file.relativePath}`;
        await this._manager.writeDeviceFile(remotePath, file.data);
      }

      await this._refreshFilesystemUsage(true);

      const summary = `Pushed ${files.length} file(s) from ${BOARD_WORKSPACE_ROOT}/ to the device.`;
      this._setMessage(summary);
      this._terminal.writeln(`[push] ${summary}`);
    } catch (error) {
      const message = this._toErrorMessage(error);
      this._setMessage(message, true);
      this._terminal.writeln(`[push] error: ${message}`);
    }
  }

  private async _refreshAuthorizedPorts(): Promise<void> {
    try {
      const ports = await this._manager.getAuthorizedPorts();
      this._authorizedValue.textContent = String(ports.length);
    } catch (error) {
      this._authorizedValue.textContent = 'error';
      this._setMessage(this._toErrorMessage(error), true);
    }
  }

  private async _refreshFilesystemUsage(silent = false): Promise<void> {
    try {
      const usage = await this._manager.queryFilesystemUsage({ path: '/' });

      if (!silent) {
        this._setMessage(`Flash usage updated from ${usage.path}.`);
      }
    } catch (error) {
      this._setMessage(this._toErrorMessage(error), true);
    }
  }

  private _renderState(): void {
    const state = this._manager.state;
    const busy = isBusy(state.status);
    const connected = state.status === 'connected';
    const supported = state.supported;
    const hasSelectedPort = !!state.portInfo;
    const controlBusy = !!state.controlBusy;

    this._supportValue.textContent = supported ? 'Available' : 'Unavailable';
    this._statusValue.textContent = state.status;
    this._statusValue.dataset.status = state.status;
    this._headerStatus.textContent = controlBusy
      ? `${state.status} · busy`
      : state.status;
    this._headerStatus.dataset.status = state.status;
    this._portValue.textContent = formatPortInfo(state.portInfo);
    this._errorValue.textContent = state.lastError ?? '—';

    this._flashUsedValue.textContent = formatBytes(state.storage?.usedBytes);
    this._flashTotalValue.textContent = formatBytes(state.storage?.totalBytes);

    if (state.baudRate) {
      this._baudInput.value = String(state.baudRate);
    }

    this._baudInput.disabled = !supported || busy || connected || controlBusy;
    this._refreshButton.disabled = !supported || busy || controlBusy;
    this._requestButton.disabled = !supported || busy || controlBusy;
    this._connectButton.disabled =
      !supported || busy || connected || !hasSelectedPort || controlBusy;
    this._disconnectButton.disabled =
      !supported || busy || !connected || controlBusy;
    this._refreshStorageButton.disabled =
      !supported || busy || !connected || controlBusy;

    this._pullButton.disabled = !supported || busy || !connected || controlBusy;
    this._pushButton.disabled = !supported || busy || !connected || controlBusy;
  }

  private _setMessage(message: string, isError = false): void {
    this._messageValue.textContent = message;
    this._messageValue.dataset.severity = isError ? 'error' : 'info';
  }

  private _makeField(
    labelText: string,
    emphasizeValue = false
  ): {
    row: HTMLDivElement;
    value: HTMLSpanElement;
  } {
    const row = document.createElement('div');
    row.className = 'jp-MicroPythonSidebar-field';

    const label = document.createElement('span');
    label.className = 'jp-MicroPythonSidebar-fieldLabel';
    label.textContent = labelText;

    const value = document.createElement('span');
    value.className = emphasizeValue
      ? 'jp-MicroPythonSidebar-fieldValue jp-MicroPythonSidebar-statusChip'
      : 'jp-MicroPythonSidebar-fieldValue';
    value.textContent = '—';

    row.appendChild(label);
    row.appendChild(value);

    return { row, value };
  }

  private _makeButton(
    label: string,
    variant: 'default' | 'primary' | 'secondary' = 'default'
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.className =
      'jp-mod-styled jp-MicroPythonSidebar-button jp-Button' +
      (variant === 'primary'
        ? ' jp-mod-accept'
        : variant === 'secondary'
          ? ' jp-MicroPythonSidebar-button-secondary'
          : '');
    button.type = 'button';
    button.textContent = label;
    return button;
  }

  private _toErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }
}
