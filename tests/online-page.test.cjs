const fs=require('node:fs');
const assert=require('node:assert/strict');

const html=fs.readFileSync('public/online.html','utf8');
const script=fs.readFileSync('public/online.js','utf8');
const css=fs.readFileSync('public/online.css','utf8');
const pages=['public/index.html','public/offline.html','public/aboutus.html','public/convert.html','public/online.html'];

for(const page of pages){
  const source=fs.readFileSync(page,'utf8');
  assert.match(source,/href="\/online"[^>]*>在线连接<\/a>|<span[^>]*>在线连接<\/span>/,`${page} must expose the online connection navigation item`);
  assert.doesNotMatch(source,/>在线解析</,`${page} must not keep the former online-analysis label`);
}

assert.match(html,/<title>在线连接 · CANAnalysis<\/title>/);
assert.doesNotMatch(html,/CAN HARDWARE BRIDGE|通过本机连接服务读取 CAN 总线，数据只在当前电脑与浏览器之间流转。/,'online page must remove the requested introductory copy');
assert.match(html,/window\.CAN_ONLINE_VALIDATED=false/,'online validation state must be controlled by one boolean variable');
assert.match(html,/dataset\.onlineValidated=String\(window\.CAN_ONLINE_VALIDATED\)/,'online validation state must be exposed to CSS');
assert.match(css,/html\[data-online-validated="false"\] body\{--online-validation-text:#858c98\}/,'unverified online page must define a shared gray text color');
assert.match(css,/html\[data-online-validated="false"\] body :is\([^}]+\)\{color:var\(--online-validation-text\)!important\}/,'unverified online page must gray all page text');
assert.match(html,/id="deviceModel"/);
assert.match(html,/id="channel"/);
assert.match(html,/id="bitrate"/);
assert.match(html,/id="connectButton"/);
assert.match(html,/id="disconnectButton"/);
assert.match(html,/只接收/);
assert.match(html,/本机连接服务/);

for(const model of ['PCAN-USB','PCAN-USB FD','USBCAN-I','USBCAN-II','USBCANFD','VN16xx','VN56xx']){
  assert.ok(script.includes(model),`online page must list ${model}`);
}
for(const bitrate of ['125000','250000','500000','800000','1000000']){
  assert.ok(script.includes(bitrate),`online page must provide ${bitrate} bit/s`);
}

assert.match(script,/ws:\/\/127\.0\.0\.1:8765/,'online page must use the loopback bridge endpoint');
assert.match(script,/listenOnly:\s*true/,'the first release must enforce receive-only mode');
assert.match(script,/action:\s*'connect'/);
assert.match(script,/action:\s*'disconnect'/);
assert.match(script,/action:\s*'list_devices'/);
assert.match(script,/listenOnlyConfirmed:\s*false/,'USBCAN-I/II must be marked as having no confirmed listen-only mode');
assert.match(script,/没有已确认的只听参数/);
assert.match(html,/id="modelNote"/,'the online page must explain why USBCAN-I\/II cannot connect');
assert.match(script,/message\.type==='stats'/,'dropped frame stats from the bridge must update the counter');

console.log('PASS: online connection page contract');
