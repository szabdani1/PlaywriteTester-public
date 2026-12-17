// Reset hook: brings the demo shop's data back to its baseline (empty cart).
const port = process.env.PORT ?? 5180;
const res = await fetch(`http://localhost:${port}/api/reset`, { method: 'POST' });
if (!res.ok) throw new Error(`reset failed: ${res.status}`);
console.log('demo-shop: cart cleared');
