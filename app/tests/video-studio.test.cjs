const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const m = { exports: {} };
const source = fs.readFileSync(require.resolve('../src/lib/videoStudio.ts'), 'utf8');
vm.runInNewContext(
  ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText,
  { module: m, exports: m.exports, require: () => ({ convertFileSrc: (id, scheme) => `http://${scheme}.localhost/${encodeURIComponent(id)}`, invoke: () => { throw Error('not used'); } }), Date },
);
const studio = m.exports;

test('production and publishing states are not conflated', () => {
  assert.equal(studio.jobStatusLabel({ status: 'rendering', publishStatus: 'not_ready' }), '本地合成完整成片中');
  assert.equal(studio.jobStatusLabel({ status: 'ready', publishStatus: 'ready' }), '完整成片待上传');
  assert.equal(studio.jobStatusLabel({ status: 'ready', publishStatus: 'editor' }), '待填写发布文案');
  assert.equal(studio.jobStatusLabel({ status: 'ready', publishStatus: 'review' }), '成片与文案待发布');
  assert.equal(studio.jobStatusLabel({ status: 'ready', publishStatus: 'verification' }), '等待小红书扫码验证');
  assert.equal(studio.jobStatusLabel({ status: 'ready', publishStatus: 'unknown' }), '发布结果待核对');
  assert.equal(studio.jobStatusLabel({ status: 'ready', publishStatus: 'published' }), '已确认发布');
});

test('only visual assets can be selected for editing', () => {
  const assets = [
    { id: 'v', kind: 'video' }, { id: 'i', kind: 'image' }, { id: 'a', kind: 'audio' },
  ];
  assert.deepEqual(studio.selectedVisualIds(['v', 'a', 'missing'], assets), ['v']);
});

test('preview URLs address only the generated job media', () => {
  assert.equal(studio.videoMediaUrl({ id: 'abc-123' }, 'video.mp4'), 'http://video.localhost/abc-123/video.mp4');
  assert.equal(studio.videoMediaUrl({ id: 'abc-123', updatedAt:'1:2' }, 'video.mp4'), 'http://video.localhost/abc-123/video.mp4?v=1%3A2');
  assert.equal(studio.videoMediaUrl({ id: 'abc-123' }, 'cover.jpg'), 'http://video.localhost/abc-123/cover.jpg');
  assert.equal(studio.videoMediaUrl({ id: 'abc-123' }, 'clips/01.mp4'), 'http://video.localhost/abc-123/clips/01.mp4');
});

test('daily counters use the local calendar day', () => {
  const now = new Date(2026, 11, 10, 23, 30);
  assert.equal(studio.isSameLocalDay(new Date(2026, 11, 10, 0, 1).toString(), now), true);
  assert.equal(studio.isSameLocalDay(new Date(2026, 11, 9, 23, 59).toString(), now), false);
  assert.equal(studio.formatDuration(65), '1:05');
});

test('library counts works once, excludes failed plans and filters by folder and usage', () => {
  const plan = {clips:[{assetId:'used'},{assetId:'used'}]};
  const stats = studio.usageByWork([{status:'ready',plan},{status:'failed',plan}]);
  assert.equal(stats.get('used'),1);
  const assets = [
    {id:'used',name:'A.mp4',path:'/湖泊/A.mp4',kind:'video',size:1},
    {id:'new',name:'B.jpg',path:'/湖泊/B.jpg',kind:'image',size:3,width:1080,height:1920},
    {id:'copy',name:'C.jpg',path:'/海岸/C.jpg',kind:'image',duplicateOf:'new',size:3},
    {id:'music',name:'a.wav',path:'/music/a.wav',kind:'audio',size:2},
  ];
  const ids = (scope,query='')=>studio.filterLibrary(assets,stats,['used'],{scope,query,kind:'all',sort:'size'}).map(a=>a.id).join(',');
  assert.equal(ids('fresh'),'new');
  assert.equal(ids('copies'),'copy');
  assert.equal(ids('hd'),'new');
  assert.equal(ids('selected'),'used');
  assert.equal(ids('all','湖泊 b.JPG'),'new');
  assert.equal(ids('all','湖泊'),'new,used');
});

test('clip removal is reversible, positional and keeps at least one shot', () => {
  const clips = ['a','v','a'].map((assetId, i) => ({assetId,startSeconds:0,endSeconds:i+1}));
  const original = {title:'draft',clips,visualReview:'old'};
  const first = studio.toggleRemovedClip(original,0);
  const last = studio.toggleRemovedClip(first,1);
  assert.equal(studio.toggleRemovedClip(last,2),last);
  const result = studio.editedPlan(last);
  assert.equal(result.clips.length,1);
  assert.equal(result.clips[0],clips[2]);
  assert.equal(studio.editDuration(result.clips),3);
  assert.equal(result.visualReview,null);
  assert.ok(!('removed' in result));
  const restored = studio.editedPlan(studio.toggleRemovedClip(last,0));
  assert.equal(restored.clips[0],clips[0]);
  assert.equal(restored.clips[1],clips[2]);
  assert.equal(original.clips.length,3);
  assert.equal(original.visualReview,'old');
  assert.equal(studio.editDuration(clips),6);
});

test('recommend by subject or explicit style and find local versions', () => {
  assert.equal(studio.suggestTrack('黄昏散步'), '心里人梦里见');
  assert.equal(studio.suggestTrack('流星'), 'Cry For Me');
  assert.equal(studio.suggestTrack('雨夜'), '空白');
  assert.equal(studio.suggestTrack('流星', 'moments'), '我会翻过那座山坡');
  assert.ok(studio.trackMatches("01 One Summer's Day.mp3", "One Summer’s Day"));
  assert.ok(studio.trackMatches("Cry_for-me.wav", "Cry For Me"));
  assert.ok(!studio.trackMatches("山间微光.mp3", "空白"));
});

test('local music follows the shot title when available', () => {
  assert.equal(studio.localScore('云过远山，树梢留白', '云', ['安静留白 - At Rest.mp3']), 'At Rest');
  assert.equal(studio.localScore('云隙微明', '', []), null);
});

test('style presets only change timing and style, preserving audio and mode', () => {
  for (const [style, seconds, song] of [
    ['sunset', 8, '幻听'], ['moments', 13, '我会翻过那座山坡'], ['vista', 17, '卡农tome'],
  ]) {
    assert.deepEqual({...studio.stylePreset(style)}, {editStyle:style, durationSeconds:seconds});
    assert.equal(studio.suggestTrack('旅行', style), song);
  }
  assert.deepEqual({...studio.stylePreset('balanced')}, {editStyle:'balanced'});
  assert.equal(studio.suggestTrack('火箭', 'vista'), 'Cry For Me');
});

test('timeline follows concatenated frame counts, independent of source offsets', () => {
  const clips = [{startSeconds:7, endSeconds:7.61}, {startSeconds:0, endSeconds:0.81}];
  const timeline = studio.clipTimeline(clips);
  assert.equal(timeline[0].frames, 18);
  assert.equal(timeline[1].start, 0.6);
  assert.equal(timeline[1].end, 1.4);
  assert.equal(studio.editDuration([]), 0);
});
