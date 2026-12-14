// pm2 settings for the InGage backend: `pm2 start ecosystem.config.cjs` (install.sh does this)
module.exports = {
  apps: [{
    name: process.env.APP_NAME || 'ingage', // ingage (Production) or ingage-qa (QA), from deploy.env
    cwd: __dirname + '/backend',
    script: 'src/server.js',
    env: { NODE_ENV: 'production', PORT: process.env.PORT || '8787' },
    max_memory_restart: '400M',
    restart_delay: 3000,
    time: true,
  }],
};
