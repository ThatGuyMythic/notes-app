// Local fake S3 for tests (s3rver), bucket "notes-media", CORS open.
import S3rver from '/home/claude/notes-app/node_modules/s3rver/lib/s3rver.js';
const cors = `<CORSConfiguration><CORSRule><AllowedOrigin>*</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader></CORSRule></CORSConfiguration>`;
const s = new S3rver({ port: 4569, address: '0.0.0.0', silent: true, directory: '/tmp/stack/s3data', resetOnClose: true,
  configureBuckets: [{ name: 'notes-media', configs: [Buffer.from(cors)] }] });
await s.run(); console.log('s3 on 4569');
