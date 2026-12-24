# Make it yours, in TypeScript

`~/.vanta/config.ts` is your editor, programmable. It's TypeScript with full typings, and it
**reloads when you save**. A mistake never breaks the editor: the old config keeps running and
the error points at your line.

```ts
import { defineConfig } from 'vanta';

export default defineConfig({
  commands: {
    'user.test': {
      title: 'Run tests',
      run: (editor) => editor.terminal.run('flutter test'),
    },
  },
  keymaps: {
    leader: { 'r t': 'user.test' }, // leader, then r t
  },
  hooks: {
    afterFileSave: (file, editor) => editor.log(`saved ${file.path}`),
  },
});
```

Open it, change the message in `user.hello`, save, and press the leader key, then `u h`.
