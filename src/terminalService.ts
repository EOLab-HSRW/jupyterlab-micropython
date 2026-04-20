import { JupyterFrontEnd } from '@jupyterlab/application';
import { MainAreaWidget } from '@jupyterlab/apputils';
import { terminalIcon } from '@jupyterlab/ui-components';

import type {
  IMicroPythonRunResult,
  IMicroPythonSerialManager,
  IMicroPythonTerminalService
} from './tokens';
import { MicroPythonTerminalWidget } from './terminalWidget';

export class MicroPythonTerminalService
  implements IMicroPythonTerminalService
{
  private _widget: MainAreaWidget<MicroPythonTerminalWidget> | null = null;

  constructor(
    private _app: JupyterFrontEnd,
    private _serialManager: IMicroPythonSerialManager
  ) {}

  open(): void {
    const widget = this._ensureWidget();

    if (!widget.isAttached) {
      this._app.shell.add(widget, 'main');
    }

    this._app.shell.activateById(widget.id);
  }

  activate(): void {
    const widget = this._ensureWidget();
    this._app.shell.activateById(widget.id);
  }

  write(text: string): void {
    const widget = this._ensureWidget();

    if (!widget.isAttached) {
      this._app.shell.add(widget, 'main');
    }

    widget.content.write(text);
    this._app.shell.activateById(widget.id);
  }

  writeln(text: string): void {
    const widget = this._ensureWidget();

    if (!widget.isAttached) {
      this._app.shell.add(widget, 'main');
    }

    widget.content.writeln(text);
    this._app.shell.activateById(widget.id);
  }

  showRunResult(title: string, result: IMicroPythonRunResult): void {
    const widget = this._ensureWidget();

    if (!widget.isAttached) {
      this._app.shell.add(widget, 'main');
    }

    widget.content.showRunResult(title, result);
    this._app.shell.activateById(widget.id);
  }

  private _ensureWidget(): MainAreaWidget<MicroPythonTerminalWidget> {
    if (!this._widget || this._widget.isDisposed) {
      const content = new MicroPythonTerminalWidget(this._serialManager);
      const widget = new MainAreaWidget({ content });

      widget.id = 'jupyterlab-micropython:terminal';
      widget.title.label = 'MicroPython Terminal';
      widget.title.caption = 'MicroPython Terminal';
      widget.title.icon = terminalIcon;
      widget.title.closable = true;

      this._widget = widget;
    }

    return this._widget;
  }
}