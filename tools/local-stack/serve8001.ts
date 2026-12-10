// Local only: runs the notify function on port 8001 (the media function uses 8000).
const orig = Deno.serve.bind(Deno);
// deno-lint-ignore no-explicit-any
(Deno as any).serve = (h: any) => orig({ port: 8001 }, h);
// push services must be https; send the test ones to a local fake
const realFetch = globalThis.fetch;
globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return realFetch(u.startsWith('https://push.test/') ? u.replace('https://push.test/', 'http://localhost:9911/') : input, init);
};
await import('../../supabase/functions/notify/index.ts');
