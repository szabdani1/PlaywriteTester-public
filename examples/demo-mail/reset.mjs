// The reset hook: puts the demo mailbox back (messages, sessions) through its API.
const port = process.env.PORT ?? 5190;
const res = await fetch(`http://127.0.0.1:${port}/api/reset`, { method: 'POST' });
if (!res.ok) {
  console.error(`reset failed: ${res.status}`);
  process.exit(1);
}
console.log('mailbox reset');
