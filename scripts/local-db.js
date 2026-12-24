// Run a backend command on the MongoDB installed on this computer, whatever MONGODB_URI in .env says.
//   npm run setup:local   create the collections and load the data
//   npm run dev:local     start the API
const script = { setup: './setup-db.js', dev: '../src/server.js' }[process.argv[2]];
if (!script) { console.error('Use: npm run setup:local  or  npm run dev:local'); process.exit(1); }
process.env.MONGODB_URI = process.env.LOCAL_MONGODB_URI || 'mongodb://127.0.0.1:27017';
process.env.DAILY_REPORT_EMAIL = 'none'; // no 6 PM report about test data
console.log('Database: ' + process.env.MONGODB_URI.replace(/\/\/[^@/]*@/, '//***@') + ' (this computer)');
process.argv.splice(2, 1);
await import(script);
