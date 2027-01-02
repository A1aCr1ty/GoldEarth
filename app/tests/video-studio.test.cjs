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

test('profile and cover comparisons handle missing old fields, net loss and real zero', () => {
  const post = {title:'风',time:'2027-01-02 19:14',views:5,status:'公开',profile:0,followers:1,cover:.12};
  const later={...post,views:15,followers:0,profile:2,cover:.20,comments:0};
  const [delta]=studio.compareReadings({collectedAt:'2027-01-03 20:00',works:[later]},
    {collectedAt:'2027-01-02 20:00',works:[post]});
  assert.equal(delta.followers,-1);
  assert.equal(delta.profile,2);
  assert.ok(Math.abs(delta.cover-.08)<1e-9);
  assert.equal(delta.comments,null);
});

test('a bundled upload treats the old suggestion as a hint, and a per-post choice as explicit', () => {
  const cfg = {douyinBgm:'',douyinCliArgs:'"D:\\GoldEarth\\resources\\video-publisher\\douyin_upload_cli.py" --bgm "{bgm}"'};
  const job = {plan:{platformBgm:'旧曲名'}};
  const song = {name:'新曲名',author:'演奏者'};
  assert.equal(studio.uploadSound(cfg,job).bundled,true);
  assert.equal(studio.uploadSound(cfg,job).keyword,'');
  assert.equal(studio.uploadSound(cfg,job,false,song).keyword,'新曲名 演奏者');
  assert.equal(studio.uploadSound(cfg,job,true,song).keyword,'原声');
  assert.equal(studio.uploadSound({...cfg,douyinBgm:'保留原声'},job).keep,true);
  assert.equal(studio.uploadSound({...cfg,douyinCliArgs:'custom {bgm}'},job,false,song).keyword,'旧曲名');
  assert.equal(studio.uploadSound(cfg,job).keyword,'');
});

test('only confirmed named Douyin receipts enter the music history or repeat warning', () => {
  const receipt = (name,day) => ({status:'ready',title:'第'+day+'条',publishedAt:'2027-01-0'+day+'T18:33:00+08:00',
    publishStatus:'published',publishMessage:'抖音回执 · 平台状态：已发布｜BGM：《'+name+'》- 乐手（按画面选曲）｜平台选曲未确认'});
  const one=receipt('蓝色的海',1),two=receipt('蓝色的海（钢琴版）',2);
  const jobs=[one,two,{...two,publishStatus:'unknown'},{...two,publishStatus:'publish_failed'},
    {...two,publishedAt:null},{...two,publishMessage:'小红书｜BGM：《别的音乐》'},
    {...two,publishMessage:'平台状态：审核中｜BGM：《别的音乐》'},
    {...two,publishMessage:'已按本地状态记录为已发布',plan:{platformBgm:'别的音乐'}}];
  const history=studio.recentMusic(jobs);
  assert.equal(history.length,2);
  assert.equal(history[0].job,two);
  assert.equal(history[0].author,'乐手');
  assert.equal(history[0].tag,'平台选曲未确认');
  assert.equal(history[0].repeated,true);
  assert.equal(history[1].repeated,false);
  assert.match(studio.recentSongWarning(jobs,'蓝色的海'),/可能重复/);
  assert.equal(studio.recentSongWarning(jobs,'新曲名'),'');
  assert.equal(studio.recentMusic([one,...Array.from({length:6},(_,i)=>receipt('新曲'+i,i+2))]).length,5);
});

test('keeping the rendered soundtrack affects one request and preserves preferences', () => {
  const config = {douyinBgm:'',douyinCliArgs:'--bgm "{bgm}"'};
  const job = {plan:{platformBgm:'local suggestion'}};
  assert.equal(studio.uploadSound(config, job, true).keyword,'原声');
  assert.equal(studio.uploadSound(config, job, true).keep,true);
  assert.equal(studio.uploadSound(config, job).keyword,'local suggestion');
  assert.equal(studio.uploadSound({...config,douyinBgm:' ORIGINAL '},job).keep,true);
  assert.equal(studio.uploadSound({...config,douyinCliArgs:'custom'},job).supported,false);
  assert.equal(config.douyinBgm,'');
});

test('manual readings keep separate first-day measurements and support earlier single saves', () => {
  const a={time:'2026-12-27 18:00',title:'a',views:8,seconds:3,status:'公开',ageHours:24};
  const b={...a,time:'2026-12-28 18:00',title:'b',views:13};
  const first={collectedAt:'2026-12-28 18:00',works:[a]};
  const second={collectedAt:'2026-12-29 18:00',works:[{...a,ageHours:48},b]};
  const third={collectedAt:'2026-12-30 18:00',works:[{...a,ageHours:72,seconds:5,views:26},b]};
  assert.equal(studio.douyinReadings(first)[0],first);
  const saved=studio.douyinReadings([second,first,third,second,null,{}, {...first,works:[null]},
    {...first,works:[{...a,status:'需优化'}]}, {...first,collectedAt:'NaN'}]);
  assert.deepEqual(Array.from(saved),[third,second,first]);
  const delta=studio.compareReadings(saved[0],saved[2]);
  assert.equal(delta.length,1);
  assert.equal(delta[0].views,18);
  assert.equal(delta[0].seconds,2);
  assert.equal(delta[0].from,24);
  assert.equal(delta[0].to,72);
});

test('mature comparisons exclude unavailable, fresh and non-public works', () => {
  const work = {status:'公开',views:20,ageHours:24,jump:0.4,five:0.1,finish:0.05};
  const data = {count:5,metrics:{jump:0.6,five:0.15,finish:0.05}};
  assert.ok(studio.comparableWork(work,true));
  for (const diff of [{ageHours:23},{ageHours:null},{views:0},{views:null},{status:'需优化'}]) {
    assert.equal(studio.comparableWork({...work,...diff},true),false);
  }
  assert.equal(studio.comparableWork({...work,ageHours:null},false),true);
  assert.match(studio.reviewAdvice(work,data,true),/回应标题/);
  assert.match(studio.reviewAdvice({...work,jump:0.7},data,true),/首镜/);
  assert.match(studio.reviewAdvice({...work,ageHours:2},data,true),/满 24/);
  assert.match(studio.reviewAdvice({...work,views:0,likes:1},data,true),/复查统计/);
  assert.match(studio.reviewAdvice(work,{...data,samples:{five:2}},true),/不足/);
});

test('only a unique confirmed job in the same hour links to a creator work', () => {
  const work = {title:'推开门 门外有一片湖',time:'2026-01-05 18:30'};
  const job = {title:'推开门',status:'ready',publishStatus:'published',publishedAt:'2026-01-05T10:30:03.315347400Z'};
  assert.equal(studio.localWork(work,[job]),job);
  for (const jobs of [[job,job],[{...job,publishStatus:'unknown'}],[{...job,title:'推开'}],
    [{...job,publishedAt:'2026-01-04T18:30:00+08:00'}],[{...job,publishedAt:null}],
    [{...job,publishMessage:'小红书已发布'}],[{...job,publishMessage:'平台状态：审核中'}]]) {
    assert.equal(studio.localWork(work,jobs),undefined);
  }
  assert.equal(studio.localWork({...work,time:''},[job]),undefined);
});

test('repeat readings match only unique public posts and preserve missing fields', () => {
  const work = {title:'波纹',time:'2026-01-01 12:30',status:'公开',views:20,ageHours:24,five:0.25,jump:0.6,saves:0};
  const before = {collectedAt:'2026-01-02 12:30',works:[work]};
  const after = {collectedAt:'2026-01-04 12:30',works:[{...work,views:38,ageHours:72,five:0.325,jump:0.52,saves:1}]};
  const [d] = studio.compareReadings(after,before);
  assert.equal(d.views,18);
  assert.equal(d.from,24);
  assert.equal(d.to,72);
  assert.equal(d.saves,1);
  assert.equal(d.shares,null);
  assert.equal((d.five*100).toFixed(2),'7.50');
  assert.equal((d.jump*100).toFixed(2),'-8.00');
  assert.equal(studio.compareReadings(before,after).length,0);
  for(const works of [[work,work],[{...work,views:0}],[{...work,status:'需优化'}],[{...work,time:'2026-01-03 12:30'}]]) {
    assert.equal(studio.compareReadings(after,{...before,works}).length,0);
  }
});

test('vertical crop shows the same area as an exported horizontal source', () => {
  const a={width:1920,height:1080,modified:'v1',kind:'video',duration:4};
  const crop=studio.portraitCrop(a);
  assert.equal(crop.adjustable,true);
  assert.equal(crop.percent,50);
  assert.equal(crop.center(0),9*1080/(2*16*1920));
  assert.equal(crop.center(100),1-crop.center(0));
  for(const position of [0,7,35,50,62,94,100]){
    const focus=crop.center(position);
    assert.ok(Math.abs(studio.portraitCrop(a,focus).percent-position)<1e-6);
    assert.ok(Math.abs(1920*focus-1080*9/32-position/100*(1920-1080*9/16))<1e-6);
  }
  assert.equal(studio.portraitCrop({width:1080,height:1920}).adjustable,false);
  assert.equal(studio.portraitCrop({width:null,height:null}).center(0),0.5);
  for(const focusX of [1.1,-0.1,NaN]) {
    assert.equal(studio.currentCue(a,{cue:{at:1,modified:'v1',focusX}}),undefined);
  }
});

test('only current video cues can be found by action or scene label', () => {
  const video={id:'one',kind:'video',name:'file11',path:'/test',modified:'a1',duration:8};
  const cue={modified:'a1',at:0,label:'指尖拨开一片绿｜瀑布',action:true};
  const catalog={one:{cue}};
  const find=(asset,scope)=>studio.filterLibrary([asset],new Map(),[],{query:'指尖 瀑布',scope,kind:'all'},catalog);
  assert.equal(find(video,'marked').length,1);
  assert.equal(find(video,'action').length,1);
  assert.equal(find({...video,modified:'b2'},'all').length,0);
  assert.equal(find({...video,kind:'image'},'action').length,0);
  for(const at of [8,8.1,-0.01,NaN]) {
    assert.equal(studio.currentCue(video,{cue:{...cue,at}}),undefined);
  }
  cue.action=false;
  assert.equal(find(video,'action').length,0);
  assert.equal(find(video,'marked').length,1);
});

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
