export type LocalAction =
  | { kind: 'launch_app'; appName: string }
  | { kind: 'search_files'; query: string; foldersOnly?: boolean; root?: string; shallow?: boolean }
  | { kind: 'open_folder'; folder: string }
  | { kind: 'create_folder'; parent: string; name: string }
  | { kind: 'prepare_antigravity'; draft: string };

export type LocalItem = { name: string; path: string; folder: boolean };
export type LocalResult = {
  ok: boolean;
  verified?: boolean;
  message: string;
  items?: LocalItem[];
  choices?: string[];
  notFound?: boolean;
  inserted?: boolean;
};
