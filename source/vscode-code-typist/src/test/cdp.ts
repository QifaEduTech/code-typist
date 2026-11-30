export class Cdp {
  private id = 0;
  private readonly waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      const callback = this.waiting.get(message.id);
      if (!callback) return;
      this.waiting.delete(message.id);
      if (message.error) callback.reject(new Error(message.error.message));
      else callback.resolve(message.result);
    });
  }
  static async connect(port: string): Promise<Cdp> {
    const response = await fetch(`http://127.0.0.1:${port}/json`);
    const pages = await response.json() as { type: string; webSocketDebuggerUrl: string; url: string }[];
    const page = pages.find(page => page.type === 'page' && page.url.includes('workbench'));
    if (!page) throw new Error('Cannot locate VS Code renderer');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('Cannot connect to test renderer')), { once: true });
    });
    return new Cdp(socket);
  }
  async send(method: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async key(key: string, code: string, keyCode: number, modifiers = 0, text?: string): Promise<void> {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {})
    });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
  }
  dispose(): void { this.socket.close(); }
}
