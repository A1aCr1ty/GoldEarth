import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

class Input {
  constructor(placeholder = '') { this.placeholder = placeholder; this.value = ''; this.files = []; }
  matches(selector) { return selector.includes('input'); }
  getAttribute(name) { return name === 'accept' && this.accept ? this.accept : null; }
  dispatchEvent() { return true; }
}
class Area {
  constructor() { this.placeholder = '正文'; this.textContent = ''; }
  matches() { return false; }
  getAttribute() { return null; }
  dispatchEvent() { return true; }
}
const file = new Input();
file.accept = 'video/mp4';
const title = new Input('填写标题');
const description = new Area();
const body = { innerText: '' };
let publishClicks = 0;
const publish = {
  textContent: '发布', disabled: false,
  getAttribute() { return null; },
  click() { publishClicks += 1; body.innerText = '扫码验证 请使用小红书APP扫码'; },
};
class Transfer {
  constructor() { this.items = { add: value => { this.files.push(value); } }; this.files = []; }
}
const context = {
  window: {}, document: {
    body,
    querySelectorAll(selector) {
      if (selector === 'input[type="file"]') return [file];
      if (selector === 'input') return [title];
      return [description];
    },
    querySelector(selector) { return selector === 'xhs-publish-btn' ? publish : null; },
  },
  location: { href: 'https://creator.xiaohongshu.com/publish/publish', pathname: '/publish/publish' },
  HTMLInputElement: Input, HTMLTextAreaElement: Area,
  Event, Blob, File, DataTransfer: Transfer, Uint8Array, atob, String,
};
vm.createContext(context);
const source = readFileSync(new URL('../src/commands/video_studio/publisher.js', import.meta.url), 'utf8');
vm.runInContext(source, context);
context.window.__geVideoPublisher.reset();
context.window.__geVideoPublisher.chunk(0, Buffer.from('complete video').toString('base64'));
const result = context.window.__geVideoPublisher.finish({
  files: [{ filename: 'video.mp4', type: 'video/mp4' }],
});
assert.equal(result.uploaded, true);
assert.equal(file.files.length, 1);
assert.equal(file.files[0].size, 14);
const rejected = context.window.__geVideoPublisher.finish({ files: [] });
assert.equal(rejected.uploaded, false);
const filled = context.window.__geVideoPublisher.fill({ title: '山湖之间', description: '雾、湖水与光\n\n#旅行' });
assert.equal(filled.titleFilled && filled.descriptionFilled, true);
assert.equal(title.value, '山湖之间');
assert.equal(description.textContent.includes('#旅行'), true);
assert.equal(context.window.__geVideoPublisher.inspect().canPublish, true);
assert.equal(context.window.__geVideoPublisher.publish().clicked, true);
assert.equal(context.window.__geVideoPublisher.publish().clicked, false);
assert.equal(publishClicks, 1);
assert.equal(context.window.__geVideoPublisher.publicationResult().state, 'verification');
body.innerText = '笔记发布成功';
assert.equal(context.window.__geVideoPublisher.publicationResult().state, 'published');
console.log('通过：完整 MP4 上传、文案填写、单次发布、扫码状态和成功状态均可识别，重复点击被拒绝。');
