// Container health check (Dockerfile HEALTHCHECK). The runtime image is
// distroless -- no shell, wget or curl -- so this asks /healthz with Node itself.
// Exit 0 = healthy, 1 = unhealthy.
const http = require('http');

const port = process.env.PORT || 8080;
// nosemgrep: problem-based-packs.insecure-transport.js-node.using-http-server.using-http-server -- loopback health probe inside the container
const req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 4000 }, (res) => {
  res.resume();
  process.exit(res.statusCode === 200 ? 0 : 1);
});
req.on('timeout', () => req.destroy(new Error('timeout')));
req.on('error', () => process.exit(1));
