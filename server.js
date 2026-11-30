const config = require('./src/config');
const { createApp } = require('./src/app');

const app = createApp();

const server = app.listen(config.port, () => {
  console.log(`listening on http://localhost:${config.port}`);
  console.log(`database    ${config.db.database} at ${config.db.host}:${config.db.port} (read-only)`);
  console.log('sign-in     against MST_USER email + password');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\n${signal} received, shutting down`);
    server.close(() => process.exit(0));
  });
}
