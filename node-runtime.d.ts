// The plugin runs in Node. Declare the built-in APIs it uses for type checking.
declare module 'node:child_process' {
  export function execFileSync(command: string, args: string[], options: {
    encoding: 'utf8';
    stdio: ['ignore', 'pipe', 'ignore'];
    timeout: number;
    killSignal: 'SIGKILL';
    windowsHide: boolean;
  }): string;
}

declare module 'node:process' {
  export const env: Record<string, string | undefined>;
}
