import { Contents } from '@jupyterlab/services';

export const BOARD_WORKSPACE_ROOT = 'board';

export interface IWorkspaceBoardFile {
  path: string;
  relativePath: string;
  data: Uint8Array;
}

function normalizeWorkspacePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function splitWorkspacePath(path: string): string[] {
  const normalized = normalizeWorkspacePath(path);
  return normalized ? normalized.split('/') : [];
}

function dirname(path: string): string {
  const parts = splitWorkspacePath(path);
  parts.pop();
  return parts.join('/');
}

function joinWorkspacePath(...parts: string[]): string {
  return parts
    .map(part => normalizeWorkspacePath(part))
    .filter(part => part.length > 0)
    .join('/');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function encodeModelContent(model: Contents.IModel): Uint8Array {
  if (model.type !== 'file') {
    throw new Error(`Expected file model for ${model.path}`);
  }

  if (typeof model.content !== 'string') {
    throw new Error(`Unsupported content payload for ${model.path}`);
  }

  if (model.format === 'text') {
    return new TextEncoder().encode(model.content);
  }

  if (model.format === 'base64') {
    return base64ToBytes(model.content);
  }

  throw new Error(`Unsupported file format for ${model.path}: ${model.format}`);
}

async function existsAsDirectory(
  contents: Contents.IManager,
  path: string
): Promise<boolean> {
  try {
    const model = await contents.get(path, { content: false });
    return model.type === 'directory';
  } catch {
    return false;
  }
}

export async function ensureWorkspaceDirectory(
  contents: Contents.IManager,
  path: string
): Promise<void> {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) {
    return;
  }

  let current = '';
  for (const part of splitWorkspacePath(normalized)) {
    current = current ? `${current}/${part}` : part;

    if (await existsAsDirectory(contents, current)) {
      continue;
    }

    await contents.save(current, {
      type: 'directory',
      path: current
    } as Partial<Contents.IModel>);
  }
}

export async function ensureBoardWorkspaceRoot(
  contents: Contents.IManager
): Promise<void> {
  await ensureWorkspaceDirectory(contents, BOARD_WORKSPACE_ROOT);
}

export function isBoardPath(
  path: string,
  boardRoot = BOARD_WORKSPACE_ROOT
): boolean {
  const normalizedPath = normalizeWorkspacePath(path);
  const normalizedRoot = normalizeWorkspacePath(boardRoot);

  return (
    normalizedPath === normalizedRoot ||
    normalizedPath.startsWith(`${normalizedRoot}/`)
  );
}

export function isBoardPythonPath(
  path: string,
  boardRoot = BOARD_WORKSPACE_ROOT
): boolean {
  return isBoardPath(path, boardRoot) && path.toLowerCase().endsWith('.py');
}

export function toBoardRelativePath(
  path: string,
  boardRoot = BOARD_WORKSPACE_ROOT
): string | null {
  const normalizedPath = normalizeWorkspacePath(path);
  const normalizedRoot = normalizeWorkspacePath(boardRoot);

  if (normalizedPath === normalizedRoot) {
    return '';
  }

  if (!normalizedPath.startsWith(`${normalizedRoot}/`)) {
    return null;
  }

  return normalizedPath.slice(normalizedRoot.length + 1);
}

export async function collectBoardWorkspaceFiles(
  contents: Contents.IManager,
  boardRoot = BOARD_WORKSPACE_ROOT
): Promise<IWorkspaceBoardFile[]> {
  const root = normalizeWorkspacePath(boardRoot);

  try {
    const rootModel = await contents.get(root, { content: true });

    if (rootModel.type !== 'directory') {
      throw new Error(`${root}/ is not a directory.`);
    }
  } catch {
    return [];
  }

  const files: IWorkspaceBoardFile[] = [];
  await collectDirectory(contents, root, root, files);
  return files;
}

async function collectDirectory(
  contents: Contents.IManager,
  currentPath: string,
  rootPath: string,
  files: IWorkspaceBoardFile[]
): Promise<void> {
  const model = await contents.get(currentPath, { content: true });

  if (model.type !== 'directory' || !Array.isArray(model.content)) {
    return;
  }

  for (const entry of model.content) {
    if (entry.type === 'directory') {
      await collectDirectory(contents, entry.path, rootPath, files);
      continue;
    }

    if (entry.type !== 'file') {
      continue;
    }

    const fileModel = await contents.get(entry.path, { content: true });
    const data = encodeModelContent(fileModel);
    const relativePath = toBoardRelativePath(fileModel.path, rootPath);

    if (relativePath === null) {
      continue;
    }

    files.push({
      path: fileModel.path,
      relativePath,
      data
    });
  }
}

export async function writeBoardWorkspaceFile(
  contents: Contents.IManager,
  relativePath: string,
  data: Uint8Array,
  boardRoot = BOARD_WORKSPACE_ROOT
): Promise<void> {
  const normalizedRelativePath = normalizeWorkspacePath(relativePath);
  const fullPath = joinWorkspacePath(boardRoot, normalizedRelativePath);

  await ensureWorkspaceDirectory(contents, dirname(fullPath));

  const text = decodeUtf8(data);

  if (text !== null) {
    await contents.save(fullPath, {
      type: 'file',
      format: 'text',
      path: fullPath,
      content: text
    } as Partial<Contents.IModel>);
    return;
  }

  await contents.save(fullPath, {
    type: 'file',
    format: 'base64',
    path: fullPath,
    content: bytesToBase64(data)
  } as Partial<Contents.IModel>);
}

export async function ensureBoardWorkspaceDirectory(
  contents: Contents.IManager,
  relativeDirPath: string,
  boardRoot = BOARD_WORKSPACE_ROOT
): Promise<void> {
  const normalizedRelativePath = normalizeWorkspacePath(relativeDirPath);
  const fullPath = joinWorkspacePath(boardRoot, normalizedRelativePath);
  await ensureWorkspaceDirectory(contents, fullPath);
}