import { isEntry, run } from './.agents/skills/microsoft-todo/scripts/todo.mjs';

export { run };
if (isEntry(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
