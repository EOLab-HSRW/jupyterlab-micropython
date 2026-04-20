import { JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import {
  Dialog,
  ICommandPalette,
  showDialog,
  ToolbarButton
} from '@jupyterlab/apputils';
import { DocumentRegistry } from '@jupyterlab/docregistry';
import { FileEditorPanel, IEditorTracker } from '@jupyterlab/fileeditor';
import { ILauncher } from '@jupyterlab/launcher';
import { Contents, IContentsManager } from '@jupyterlab/services';
import {
  fileUploadIcon,
  runIcon,
  terminalIcon
} from '@jupyterlab/ui-components';
import { DisposableDelegate } from '@lumino/disposable';

import {
  IMicroPythonSerialManager,
  IMicroPythonTerminalService
} from './tokens';
import { MicroPythonSerialManager } from './serialManager';
import { MicroPythonSidebar } from './serialPanel';
import { MicroPythonTerminalService } from './terminalService';
import { isBoardPythonPath, toBoardRelativePath } from './boardWorkspace';
import { microPythonIcon } from './icons';

const OPEN_TERMINAL_COMMAND = 'jupyterlab-micropython:open-terminal';
const RUN_ACTIVE_FILE_COMMAND = 'jupyterlab-micropython:run-active-file';
const PUSH_ACTIVE_FILE_COMMAND = 'jupyterlab-micropython:push-active-file';

type IEditorContext = DocumentRegistry.IContext<DocumentRegistry.IModel>;

function getCurrentEditorContext(
  editorTracker: IEditorTracker
): IEditorContext | null {
  const widget = editorTracker.currentWidget as
    | (FileEditorPanel & { context?: IEditorContext })
    | null;

  return widget?.context ?? null;
}

function getActiveBoardPythonPath(
  editorTracker: IEditorTracker
): string | null {
  const context = getCurrentEditorContext(editorTracker);
  if (!context || !isBoardPythonPath(context.path)) {
    return null;
  }

  return context.path;
}

function toDevicePathFromBoardPath(boardPath: string): string {
  const relativePath = toBoardRelativePath(boardPath);
  if (relativePath === null) {
    throw new Error(`Path is not inside board/: ${boardPath}`);
  }

  return `/${relativePath}`;
}

const serialManagerPlugin: JupyterFrontEndPlugin<IMicroPythonSerialManager> = {
  id: 'jupyterlab-micropython:serial-manager',
  description: 'Shared Web Serial manager for MicroPython features.',
  autoStart: true,
  provides: IMicroPythonSerialManager,
  activate: (_app: JupyterFrontEnd): IMicroPythonSerialManager => {
    return new MicroPythonSerialManager();
  }
};

const terminalServicePlugin: JupyterFrontEndPlugin<IMicroPythonTerminalService> =
  {
    id: 'jupyterlab-micropython:terminal-service',
    description:
      'MicroPython terminal widget, command palette entry, and launcher entry.',
    autoStart: true,
    requires: [IMicroPythonSerialManager, ICommandPalette],
    optional: [ILauncher],
    provides: IMicroPythonTerminalService,
    activate: (
      app: JupyterFrontEnd,
      serialManager: IMicroPythonSerialManager,
      palette: ICommandPalette,
      launcher: ILauncher | null
    ): IMicroPythonTerminalService => {
      const terminalService = new MicroPythonTerminalService(app, serialManager);

      app.commands.addCommand(OPEN_TERMINAL_COMMAND, {
        label: 'MicroPython Terminal',
        caption: 'Open the MicroPython serial terminal',
        icon: terminalIcon,
        execute: () => {
          terminalService.open();
        }
      });

      palette.addItem({
        command: OPEN_TERMINAL_COMMAND,
        category: 'MicroPython'
      });

      if (launcher) {
        launcher.add({
          command: OPEN_TERMINAL_COMMAND,
          category: 'Other',
          rank: 1
        });
      }

      return terminalService;
    }
  };

const serialSidebarPlugin: JupyterFrontEndPlugin<void> = {
  id: 'jupyterlab-micropython:sidebar',
  description: 'Micro python sidebar.',
  autoStart: true,
  requires: [
    IMicroPythonSerialManager,
    IMicroPythonTerminalService,
    IContentsManager
  ],
  activate: (
    app: JupyterFrontEnd,
    serialManager: IMicroPythonSerialManager,
    terminalService: IMicroPythonTerminalService,
    contents: Contents.IManager
  ): void => {
    const widget = new MicroPythonSidebar(
      serialManager,
      contents,
      terminalService
    );

    app.shell.add(widget, 'left', { rank: 850 });

    app.commands.addCommand('jupyterlab-micropython:activate-sidebar', {
      label: 'Show MicroPython',
      icon: microPythonIcon,
      execute: () => {
        app.shell.activateById(widget.id);
      }
    });

  }
};

class RunOnDeviceButtonExtension
  implements
    DocumentRegistry.IWidgetExtension<FileEditorPanel, DocumentRegistry.IModel>
{
  constructor(
    private _app: JupyterFrontEnd,
    private _serialManager: IMicroPythonSerialManager
  ) {}

  createNew(
    panel: FileEditorPanel,
    context: DocumentRegistry.IContext<DocumentRegistry.IModel>
  ) {
    const runButton = new ToolbarButton({
      icon: runIcon,
      label: 'Run on device',
      onClick: () => {
        void this._app.commands.execute(RUN_ACTIVE_FILE_COMMAND);
      }
    });

    const pushButton = new ToolbarButton({
      icon: fileUploadIcon,
      label: 'Push to device',
      onClick: () => {
        void this._app.commands.execute(PUSH_ACTIVE_FILE_COMMAND);
      }
    });

    const updateButtons = () => {
      const runnable = isBoardPythonPath(context.path);
      const enabled =
        runnable &&
        this._serialManager.state.status === 'connected' &&
        !this._serialManager.state.controlBusy;

      runButton.setHidden(!runnable);
      runButton.enabled = enabled;

      pushButton.setHidden(!runnable);
      pushButton.enabled = enabled;
    };

    context.pathChanged.connect(updateButtons);
    this._serialManager.stateChanged.connect(updateButtons);

    updateButtons();
    panel.toolbar.insertItem(10, 'runOnDevice', runButton);
    panel.toolbar.insertItem(11, 'pushToDevice', pushButton);

    return new DisposableDelegate(() => {
      context.pathChanged.disconnect(updateButtons);
      this._serialManager.stateChanged.disconnect(updateButtons);
      runButton.dispose();
      pushButton.dispose();
    });
  }
}

const editorRunPlugin: JupyterFrontEndPlugin<void> = {
  id: 'jupyterlab-micropython:editor-run',
  description:
    'Run board/*.py files on the connected MicroPython device from the file editor.',
  autoStart: true,
  requires: [
    IMicroPythonSerialManager,
    IMicroPythonTerminalService,
    IEditorTracker,
    ICommandPalette
  ],
  activate: (
    app: JupyterFrontEnd,
    serialManager: IMicroPythonSerialManager,
    terminalService: IMicroPythonTerminalService,
    editorTracker: IEditorTracker,
    palette: ICommandPalette
  ): void => {
    app.docRegistry.addWidgetExtension(
      'Editor',
      new RunOnDeviceButtonExtension(app, serialManager)
    );

    app.commands.addCommand(RUN_ACTIVE_FILE_COMMAND, {
      label: 'Run on device',
      caption:
        'Run the active board/*.py file on the connected MicroPython device',
      icon: runIcon,
      isEnabled: () => {
        const path = getActiveBoardPythonPath(editorTracker);

        return (
          !!path &&
          serialManager.state.status === 'connected' &&
          !serialManager.state.controlBusy
        );
      },
      execute: async () => {
        const context = getCurrentEditorContext(editorTracker);
        if (!context || !isBoardPythonPath(context.path)) {
          return;
        }

        const path = context.path;
        const code = context.model.toString();

        terminalService.open();
        terminalService.writeln(`$ Running ${path} on device`);

        try {
          const result = await serialManager.runCode(code, {
            filename: path,
            timeoutMs: 30000
          });
          terminalService.showRunResult(path, result);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          terminalService.writeln(`[run] error: ${message}`);
          throw error;
        }
      }
    });

    app.commands.addCommand(PUSH_ACTIVE_FILE_COMMAND, {
      label: 'Push file to device',
      caption:
        'Upload the active board/*.py file to the connected MicroPython device',
      icon: fileUploadIcon,
      isEnabled: () => {
        const path = getActiveBoardPythonPath(editorTracker);

        return (
          !!path &&
          serialManager.state.status === 'connected' &&
          !serialManager.state.controlBusy
        );
      },
      execute: async () => {
        const context = getCurrentEditorContext(editorTracker);
        if (!context || !isBoardPythonPath(context.path)) {
          return;
        }

        const boardPath = context.path;
        const devicePath = toDevicePathFromBoardPath(boardPath);
        const code = context.model.toString();
        const data = new TextEncoder().encode(code);

        let shouldOverwrite = true;
        const exists = await serialManager.devicePathExists(devicePath);

        if (exists) {
          const result = await showDialog({
            title: 'Overwrite device file?',
            body:
              `A file already exists on the device at ${devicePath}. ` +
              'Pushing this file will overwrite the existing device copy.',
            buttons: [
              Dialog.cancelButton({ label: 'Cancel' }),
              Dialog.okButton({ label: 'Overwrite' })
            ]
          });

          shouldOverwrite = result.button.accept;
        }

        if (!shouldOverwrite) {
          terminalService.writeln(`[push] canceled for ${devicePath}`);
          return;
        }

        terminalService.open();
terminalService.writeln(`$ Pushing ${boardPath} to ${devicePath}`);

try {
  await serialManager.writeDeviceFile(devicePath, data);
  terminalService.writeln(`[push] uploaded ${devicePath}`);
  terminalService.writeln('[push] soft resetting device...');

  await serialManager.softReset();

  terminalService.writeln('[push] soft reset sent.');
} catch (error) {
  const message =
    error instanceof Error ? error.message : String(error);
  terminalService.writeln(`[push] error: ${message}`);
  throw error;
}

      }
    });

    palette.addItem({
      command: RUN_ACTIVE_FILE_COMMAND,
      category: 'MicroPython'
    });

    palette.addItem({
      command: PUSH_ACTIVE_FILE_COMMAND,
      category: 'MicroPython'
    });
  }
};

const plugins: Array<JupyterFrontEndPlugin<any>> = [
  serialManagerPlugin,
  terminalServicePlugin,
  serialSidebarPlugin,
  editorRunPlugin
];

export default plugins;

export * from './tokens';
export * from './serialManager';
export * from './serialPanel';
export * from './terminalWidget';
export * from './terminalService';
export * from './boardWorkspace';
