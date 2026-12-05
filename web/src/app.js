import { allBooks, saveBook, deleteBook, extensions, extension, readSettings, writeSettings, readProgress, writeProgress } from './storage.js';
import { createReader } from './book.js';
import { prepareOffline, offlineReady, synthOffline, synthOnline, configureOnlineVoice, onlineVoiceReady } from './voice.js';
import { receiveBooks, sendBooks } from './transfer.js';

const $ = id => document.getElementById(id);
const make = (tag,text,attrs={}) => {
  const el=document.createElement(tag);
  if(text) el.textContent=text;
  for(const [key,value] of Object.entries(attrs)) el.setAttribute(key,value);
  return el;
};
const button = (name,fn) => {
  const el=make('button',name,{type:'button'});
  el.addEventListener('click',fn);
  return el;
};
const errorText = err => err?.message ?? String(err);
const settings={theme:'light',dayTheme:'light',nightTheme:'dark',size:19,serif:true,zoom:1,speed:1,voice:'offline',timer:0,...readSettings()};
const dialog=$('dialog'), body=$('dialog-body'), paper=$('paper'), audio=$('audio');
let library=[], current, reader, noticeTimer, receiver, consent;
let openToken=0, audioRun=0, chunks=[], chunkIndex=0, audioURL, audioRequest, sleep, highlight, autoTransition=false;
let generating=false, paused=false;
let saveProgressTimer, activeExport;
const speechName = voice => ({offline:'AI tiếng Việt offline',system:'Giọng hệ thống', 'vi-VN-HoaiMyNeural':'Hoài My','vi-VN-NamMinhNeural':'Nam Minh'})[voice] ?? 'AI tiếng Việt';
const silent = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';

function notify(text) {
  clearTimeout(noticeTimer);
  $('notice').textContent=text;
  noticeTimer=setTimeout(()=>$('notice').textContent='',6200);
}
function modal(title) {
  $('dialog-title').textContent=title;
  body.replaceChildren();
  body.className='';
  if(!dialog.open) dialog.showModal();
  return body;
}
function field(label,input) {
  const wrapper=make('label',label,{class:'field'});
  wrapper.append(input);
  return wrapper;
}
function select(options,value) {
  const el=make('select');
  for(const [key,label] of options) el.add(new Option(label,key));
  el.value=String(value);
  return el;
}
const text = s => make('p',s,{class:'dialog-note'});
const fileSize = size => size < 1048576 ? (Math.max(1,Math.round(size/1024))+' KB') : ((size/1048576).toFixed(1)+' MB');

async function refreshLibrary() {
  library=await allBooks();
  renderLibrary();
}
function renderLibrary() {
  const search=$('search').value.trim().toLocaleLowerCase('vi');
  const found=library
    .filter(item=>item.name.toLocaleLowerCase('vi').includes(search))
    .map(book=>({book,progress:readProgress(book.id)}))
    .sort((a,b)=>(b.progress.lastRead ?? 0)-(a.progress.lastRead ?? 0) || a.book.name.localeCompare(b.book.name,'vi'));
  $('books').replaceChildren();
  $('book-count').textContent='Thư viện · '+found.length+' cuốn sách';
  $('empty').hidden=library.length!==0 || !!search;
  if (!found.length && search) $('books').append(text('Không tìm thấy sách phù hợp.'));
  for(const {book,progress} of found){
    const card=make('article','',{class:'book'});
    const format=extension(book.name);
    const cover=make('span',format.toUpperCase(),{class:'book-cover','data-format':format,'aria-hidden':'true'});
    const info=make('span','',{class:'book-info'});
    const title=button('',()=>void openBook(book));
    title.className='book-open';
    info.append(make('strong',book.name.replace(/\.[^.]+$/,'')),make('small',[fileSize(book.file.size),progress.label && 'Đang đọc: '+progress.label].filter(Boolean).join(' · ')));
    title.append(cover,info);
    const menu=button('⋯',()=>bookMenu(book));
    menu.className='book-menu';menu.setAttribute('aria-label','Tùy chọn sách '+book.name);
    card.append(title,menu);
    $('books').append(card);
  }
}
function bookMenu(book){
  const section=modal(book.name);
  const row=make('div','',{class:'dialog-actions'});
  row.append(button('Đọc sách',()=>{dialog.close();void openBook(book);}),
    button('Xuất sách',()=>void exportBook(book)),
    button('Xóa khỏi thư viện',()=>{
      const panel=modal('Xóa khỏi thư viện?');
      panel.append(text(book.name),button('Xóa sách',async()=>{
        try{await deleteBook(book.id);localStorage.removeItem('readbox-progress:'+book.id);dialog.close();await refreshLibrary();}
        catch(error){notify(errorText(error));}
      }),button('Giữ lại',()=>dialog.close()));
    }));
  section.append(row);
}
async function importBooks(files,{strict=false}={}) {
  let count=0;
  for(const file of files) {
    if(!file.size || !extensions.includes(extension(file.name))) {
      if(strict) throw new Error('Định dạng sách không hỗ trợ hoặc file trống.');
      continue;
    }
    const id=crypto.randomUUID();
    await saveBook({id,name:file.name,file,added:Date.now()});
    count++;
  }
  await refreshLibrary();
  if(count) void navigator.storage?.persist?.().catch(()=>{});
  return count;
}
async function exportBook(book) {
  if(activeExport) return;
  activeExport=true;
  try {
    const file=new File([book.file],book.name,{type:book.file.type || 'application/octet-stream'});
    if(navigator.canShare?.({files:[file]})) {
      await navigator.share({files:[file]});
    } else {
      const href=URL.createObjectURL(file);
      const link=make('a','',{href,download:file.name});
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(href),30000);
    }
  } catch(error) { if(error.name!=='AbortError') notify('Không xuất được sách. '+errorText(error)); }
  finally {activeExport=false;}
}
function flushProgress() {
  if(!current || !reader) return;
  clearTimeout(saveProgressTimer);
  const {index,cfi,ratio,label}=reader.state;
  try{writeProgress(current.id,{index,cfi,ratio,label,lastRead:Date.now()});}catch{/* a full library remains readable */}
}
function exitReader(){
  ++openToken;
  stopVoice();flushProgress();reader?.destroy();reader=null;current=null;
  paper.replaceChildren(); $('reader').hidden=true;$('library').hidden=false;
  document.body.classList.remove('reading'); renderLibrary();
}
async function openBook(book){
  const token=++openToken;
  stopReceiver();
  stopVoice();flushProgress();reader?.destroy();reader=null;
  current=book;
  $('reading-name').textContent=book.name.replace(/\.[^.]+$/,'');
  $('library').hidden=true;$('reader').hidden=false;
  document.body.classList.add('reading');
  paper.replaceChildren(text('Đang mở sách…'));
  $('jump').textContent='Đang tải';
  $('seek').disabled=true;
  $('toc').textContent=['pdf','cbz'].includes(extension(book.name)) ? 'Chọn trang' : 'Mục lục';
  showNightState();
  try {
    const result=await createReader(new File([book.file],book.name),paper,readProgress(book.id),()=>{
      if(token!==openToken || !reader)return;
      updateNav();
      clearTimeout(saveProgressTimer);saveProgressTimer=setTimeout(flushProgress,250);
    },amount=>token===openToken ? moveReader(amount) : undefined);
    if(token!==openToken){result.destroy();return;}
    reader=result;
    await reader.apply(settings);
    updateNav();
    flushProgress();
  }catch(error){
    if(token!==openToken)return;
    exitReader();notify('Không mở được sách. '+errorText(error));
  }
}
function updateNav(){
  if(!reader)return;
  const {index,total,label}=reader.state;
  $('jump').textContent=(label || ('Mục '+(index+1)))+' / '+total;
  const seek=$('seek');
  seek.max=String(total);
  seek.value=String(index+1);
  seek.disabled=total<2;
}
async function moveReader(amount) {
  if(!reader)return;
  stopVoice();
  try{await reader.step(amount);updateNav();flushProgress();}catch(error){notify(errorText(error));}
}
function jumpDialog(){
  if(!reader)return;
  const section=modal('Chuyển trang hoặc chương');
  const input=make('input','',{type:'number',min:'1',max:String(reader.state.total),value:String(reader.state.index+1),inputmode:'numeric'});
  section.append(field('Vị trí (1–'+reader.state.total+')',input),button('Mở vị trí',async()=>{
    if(!input.reportValidity())return;
    stopVoice();dialog.close();
    try{await reader.show(Number(input.value)-1);updateNav();flushProgress();}catch(error){notify(errorText(error));}
  }));
}
function tocDialog(){
  if(!reader)return;
  if(!reader.toc.length){jumpDialog();return;}
  const section=modal('Mục lục');section.className='toc-list';
  const render=(items,depth) => {
    if(depth>8)return;
    for(const item of items){
      const go=button('  '.repeat(depth)+(item.label ?? 'Mục'),async()=>{
        stopVoice();dialog.close();
        try{await reader.go(item.href ?? item.dest);updateNav();flushProgress();}catch(error){notify(errorText(error));}
      });
      go.style.paddingInlineStart=(12+12*depth)+'px';
      section.append(go);
      if(item.subitems?.length)render(item.subitems,depth+1);
    }
  };
  render(reader.toc,0);
}
function isNightTheme(theme) {
  return theme==='dark' || theme==='black';
}
function showNightState(){
  const dark=isNightTheme(settings.theme);
  $('night').setAttribute('aria-pressed', String(dark));
  $('night-icon').textContent=dark?'☀':'☾';
  $('night-label').textContent=dark?'Ban ngày':'Đọc đêm';
}
async function applyAppearance(theme, extra={}) {
  Object.assign(settings,extra,{theme,[isNightTheme(theme)?'nightTheme':'dayTheme']:theme});
  writeSettings(settings);
  showNightState();
  try{await reader?.apply(settings);}
  catch(error){notify('Không đổi được giao diện đọc. '+errorText(error));}
}
function appearanceDialog(){
  const section=modal('Giao diện đọc');
  const theme=select([['light','Sáng'],['sepia','Màu giấy'],['dark','Tối'],['black','Đen']],settings.theme);
  const font=select([['true','Có chân'],['false','Không chân']],String(settings.serif));
  const size=make('input','',{type:'number',min:'13',max:'40',value:String(settings.size)});
  const zoom=select([[1,'Vừa màn hình'],[1.25,'125%'],[1.5,'150%'],[2,'200%']],settings.zoom);
  section.append(field('Chủ đề',theme),field('Kiểu chữ',font),field('Cỡ chữ',size),field('Thu phóng PDF và truyện tranh',zoom),button('Áp dụng',async()=>{
    if(!size.reportValidity())return;
    dialog.close();
    await applyAppearance(theme.value,{serif:font.value==='true',size:Number(size.value),zoom:Number(zoom.value)});
  }));
}
function voiceDialog(){
  const section=modal('Cài đặt giọng đọc');
  const voice=select([
    ['offline','AI tiếng Việt · chạy offline'],
    ['vi-VN-HoaiMyNeural','Hoài My · online'],
    ['vi-VN-NamMinhNeural','Nam Minh · online'],
    ['system','Giọng hệ thống iPhone'],
  ],settings.voice);
  const speed=select([[.7,'0,7×'],[.85,'0,85×'],[1,'1×'],[1.15,'1,15×'],[1.3,'1,3×'],[1.5,'1,5×'],[1.75,'1,75×'],[2,'2×']],settings.speed);
  const timer=select([[0,'Tắt'],[15,'15 phút'],[30,'30 phút'],[45,'45 phút'],[60,'60 phút'],[90,'90 phút']],settings.timer);
  const info=text(offlineReady()?'Gói AI tiếng Việt đã sẵn sàng trên thiết bị này.':'Tải gói AI một lần khi có mạng để đọc thành tiếng offline. Dung lượng tùy thiết bị, khoảng 90 MB.');
  const download=button(offlineReady()?'Kiểm tra gói AI':'Tải giọng AI offline',async()=>{
    download.disabled=true;
    try {
      await prepareOffline(message=>info.textContent=message);
      info.textContent='Giọng AI đã sẵn sàng. Bạn có thể tắt mạng và mở sách để nghe.';
      download.textContent='Kiểm tra gói AI';
    }catch(error){info.textContent='Chưa chuẩn bị được giọng AI. '+errorText(error);}
    finally{download.disabled=false;}
  });
  const azure=make('details');
  const region=make('input','',{placeholder:'Ví dụ: southeastasia',autocomplete:'off'});
  const key=make('input','',{type:'password',autocomplete:'off'});
  const azureInfo=text(onlineVoiceReady()?'Đã cấu hình cho phiên hiện tại.':'Cần tài khoản Azure Speech để dùng Hoài My hoặc Nam Minh. Khóa chỉ dùng trong phiên này.');
  azure.append(make('summary','Thiết lập giọng online'),azureInfo,field('Vùng Azure',region),field('Khóa Azure Speech',key),button('Dùng cho phiên này',()=>{
    try{configureOnlineVoice(region.value,key.value);key.value='';azureInfo.textContent='Đã lưu trong phiên. Yêu cầu sẽ gửi đoạn sách đang đọc đến Azure Speech.';}
    catch(error){azureInfo.textContent=errorText(error);}
  }));
  const model=make('a','Mô hình giọng Việt Piper / VAIS 1000',{href:'https://huggingface.co/rhasspy/piper-voices/blob/main/vi/vi_VN/vais1000/medium/MODEL_CARD',target:'_blank',rel:'noopener noreferrer'});
  const credit=text('');credit.append(model);
  section.append(field('Giọng đọc',voice),field('Tốc độ',speed),field('Hẹn giờ tắt',timer),info,download,credit,azure,
    button('Lưu cài đặt',()=>{
      const changed=settings.voice!==voice.value;
      Object.assign(settings,{voice:voice.value,speed:Number(speed.value),timer:Number(timer.value)});
      writeSettings(settings);dialog.close();
      if(!$('audio-tools').hidden){
        audio.playbackRate=settings.speed;setSleep();
        if(changed)void playChunk(chunkIndex);
      }
    }));
}
function setSleep(){
  clearTimeout(sleep);
  if(settings.timer) sleep=setTimeout(()=>{stopVoice();notify('Đã dừng đọc theo hẹn giờ.');},settings.timer*60000);
}
function stopVoice(){
  audioRun++;audioRequest?.abort();audioRequest=null;
  audio.pause();audio.removeAttribute('src');audio.load();
  if(audioURL)URL.revokeObjectURL(audioURL);audioURL=null;
  if('speechSynthesis' in window)window.speechSynthesis.cancel();
  clearTimeout(sleep);highlight?.classList.remove('audio-active');highlight=null;
  $('audio-tools').hidden=true;
  chunks=[];chunkIndex=0;paused=false;generating=false;autoTransition=false;
}
function splitBlocks(blocks){
  const result=[];
  for(const {text,el} of blocks){
    let piece='';
    for(const word of text.split(/\s+/)){
      if(piece && piece.length+word.length+1>285){result.push({text:piece,el});piece='';}
      piece+=(piece?' ':'')+word;
    }
    if(piece)result.push({text:piece,el});
  }
  return result;
}
async function loadChunks(){
  let jumped=0;
  while(reader && jumped<10){
    const blocks=await reader.state.getBlocks();
    if(blocks.length){chunks=splitBlocks(blocks);return chunks.length>0;}
    if(!(await reader.nextChapter()))return false;
    jumped++;
  }
  return false;
}
function setAudioState(status){
  $('audio-status').textContent=status;
  $('pause').textContent=paused?'Tiếp tục':'Tạm dừng';
  $('pause').disabled=generating;
}
function systemSpeech(value,run){
  if(!('speechSynthesis' in window))throw new Error('Thiết bị không có giọng hệ thống.');
  const engine=window.speechSynthesis;
  const utterance=new SpeechSynthesisUtterance(value);
  utterance.lang='vi-VN';
  utterance.rate=settings.speed;
  utterance.voice=engine.getVoices().find(v=>v.localService && /^vi([-_]|$)/i.test(v.lang)) ?? null;
  utterance.onend=()=>{if(run===audioRun)void advance(1);};
  utterance.onerror=e=>{if(run===audioRun && e.error!=='interrupted')setAudioState('Giọng hệ thống không phát được.');};
  engine.cancel();engine.speak(utterance);
}
async function playChunk(index){
  if(index<0 || index>=chunks.length || !reader)return;
  const run=++audioRun;
  audioRequest?.abort();audioRequest=new AbortController();
  const signal=audioRequest.signal;
  const {text:value,el}=chunks[index];
  chunkIndex=index;
  highlight?.classList.remove('audio-active');highlight=el;
  highlight?.classList.add('audio-active');
  const bounds=highlight?.getBoundingClientRect();
  if(bounds && (bounds.bottom<0 || bounds.top>innerHeight))highlight.scrollIntoView({block:'center'});
  paused=false;generating=false;
  audio.pause();
  if('speechSynthesis' in window)window.speechSynthesis.cancel();
  let voice=settings.voice;
  try {
    if(voice==='system'){setAudioState('Giọng hệ thống · '+(index+1)+'/'+chunks.length);systemSpeech(value,run);return;}
    generating=true;setAudioState('Đang tạo giọng đọc · '+(index+1)+'/'+chunks.length);
    let blob;
    if(voice!=='offline' && onlineVoiceReady() && navigator.onLine){
      try{blob=await synthOnline(voice,value,signal);}
      catch(error){if(!offlineReady())throw error;}
    }
    if(!blob){
      voice='offline';
      if(!offlineReady())throw new Error('Vào Cài đặt để tải giọng AI offline hoặc thiết lập giọng online.');
      blob=await synthOffline(value);
    }
    if(run!==audioRun)return;
    if(audioURL)URL.revokeObjectURL(audioURL);
    audioURL=URL.createObjectURL(blob);audio.src=audioURL;audio.playbackRate=settings.speed;
    generating=false;
    setAudioState(speechName(voice)+' · '+(index+1)+'/'+chunks.length);
    try{await audio.play();}
    catch(error){
      if(run!==audioRun)return;
      paused=true;setAudioState('Chạm Tiếp tục để phát.');
    }
  }catch(error){
    if(run!==audioRun)return;
    generating=false;setAudioState(errorText(error));notify(errorText(error));
  }
}
async function advance(amount){
  if(autoTransition)return;
  const index=chunkIndex+amount;
  if(index>=0 && index<chunks.length){await playChunk(index);return;}
  if(amount<0)return;
  autoTransition=true;
  const run=audioRun;
  try{
    if(await reader?.nextChapter() && await loadChunks() && run===audioRun)await playChunk(0);
    else if(run===audioRun){stopVoice();notify('Đã đọc hết phần nội dung còn lại.');}
  }catch(error){if(run===audioRun)notify(errorText(error));}
  finally{autoTransition=false;}
}
async function listen(){
  if(!reader)return;
  if(!$('audio-tools').hidden){voiceDialog();return;}
  if(settings.voice!=='system' && !offlineReady() && !onlineVoiceReady()){
    voiceDialog();notify('Tải giọng AI offline để bắt đầu nghe.');return;
  }
  audio.src=silent;
  void audio.play().catch(()=>{});
  $('audio-tools').hidden=false;setAudioState('Đang tìm đoạn văn…');
  try{
    if(!await loadChunks()){stopVoice();notify('Không tìm thấy văn bản để đọc. PDF scan và truyện tranh cần có văn bản nhận dạng trước.');return;}
    setSleep();await playChunk(0);
  }catch(error){stopVoice();notify(errorText(error));}
}
function setMediaActions() {
  if(!navigator.mediaSession)return;
  for(const [action,handler] of [['play',()=>void togglePause(false)],['pause',()=>void togglePause(true)],['previoustrack',()=>void advance(-1)],['nexttrack',()=>void advance(1)]]) {
    try{navigator.mediaSession.setActionHandler(action,handler);}catch{/* action not available */}
  }
}
async function togglePause(target=!paused){
  if(generating || $('audio-tools').hidden)return;
  paused=target;
  if(settings.voice==='system' && 'speechSynthesis' in window)
    target ? window.speechSynthesis.pause() : window.speechSynthesis.resume();
  else if(target)audio.pause();
  else if(audioURL){try{await audio.play();}catch(error){paused=true;notify(errorText(error));}}
  else await playChunk(chunkIndex);
  $('pause').textContent=paused?'Tiếp tục':'Tạm dừng';
}
audio.addEventListener('ended',()=>{if(audioURL&&!$('audio-tools').hidden)void advance(1);});
audio.addEventListener('playing',()=>{
  if(!audioURL || !navigator.mediaSession)return;
  if('MediaMetadata' in window)navigator.mediaSession.metadata=new MediaMetadata({
    title:current?.name ?? 'ReadBox',artist:'ReadBox',artwork:[{src:new URL('assets/icon-512.png',document.baseURI).href,sizes:'512x512',type:'image/png'}],
  });
  setMediaActions();
});

function stopReceiver(){
  const prior=receiver;
  receiver=null;
  prior?.close();
  if(consent){consent(false);consent=null;}
  $('wifi-panel').hidden=true;
  $('wifi-panel').replaceChildren();
  $('wifi').textContent='Nạp Wi‑Fi';
  $('wifi').setAttribute('aria-expanded','false');
}
function senderURL(code){
  const link=new URL('./',document.baseURI);
  link.search='?gui-sach';
  if(code)link.hash=new URLSearchParams({ma:code}).toString();
  return link;
}
function wifiPanel(){
  const section=$('wifi-panel');
  if(!section.hidden){stopReceiver();return;}
  section.hidden=false;
  $('wifi').textContent='Tắt Wi‑Fi';
  $('wifi').setAttribute('aria-expanded','true');
  const link=make('a',senderURL().href,{href:senderURL().href,target:'_blank',rel:'noopener'});
  const instructions=text('Mở trang này trên máy tính, nhập mã bên dưới rồi kéo thả sách.');
  instructions.append(document.createElement('br'),link);
  const code=make('div','Đang tạo mã…',{class:'wifi-code','aria-live':'polite'});
  const status=text('');
  status.classList.add('wifi-status');
  status.setAttribute('role','status');
  const copy=button('Sao chép link có mã',async()=>{
    try{await navigator.clipboard.writeText(senderURL(receiver.code).href);notify('Đã sao chép link gửi sách.');}
    catch{notify('Mở trang gửi trên máy tính và nhập mã đang hiện.');}
  });
  copy.disabled=true;
  const actions=make('div','',{class:'dialog-actions'});
  const approval=make('div','',{class:'dialog-actions'});
  actions.append(copy);
  section.append(instructions,code,actions,status,approval);
  if(!navigator.onLine){code.textContent='Cần Internet để tạo mã';return;}
  receiver=receiveBooks({
    ask:()=>new Promise(resolve=>{
      consent?.(false);
      consent=resolve;
      status.textContent='Máy tính muốn gửi sách.';
      const decide=allow=>{approval.replaceChildren();consent=null;resolve(allow);status.textContent=allow?'Đã kết nối. Đang chờ sách.':'Đã từ chối.';};
      const accept=button('Nhận sách',()=>decide(true));
      approval.replaceChildren(accept,button('Từ chối',()=>decide(false)));
      accept.focus();
    }),
    onFile:file=>importBooks([file],{strict:true}),
    onStatus:message=>status.textContent=message,
  });
  const thisReceiver=receiver;
  receiver.ready.then(()=>{
    if(receiver!==thisReceiver)return;
    code.textContent=thisReceiver.code;
    copy.disabled=false;
  }).catch(()=>{
    if(receiver!==thisReceiver)return;
    code.textContent='Chưa tạo được mã';
    status.textContent='Tắt rồi bật lại Nạp Wi‑Fi để thử lại.';
  });
}
function setupSender(pairCode){
  $('library').hidden=true;
  $('sender').hidden=false;
  const section=$('sender-body');
  const code=make('input','',{type:'text',maxlength:'10',autocomplete:'off',autocapitalize:'none',spellcheck:'false',placeholder:'Mã trên iPhone'});
  if(/^[a-z2-9]{10}$/i.test(pairCode))code.value=pairCode.toLowerCase();
  const input=make('input','',{type:'file',multiple:'',accept:extensions.map(ext=>'.'+ext).join(',')});
  const drop=make('label','Kéo thả sách vào đây hoặc chọn tệp',{class:'drop'});
  const info=text('');
  info.setAttribute('role','status');
  drop.append(input);
  let files=[];
  function choose(value){files=Array.from(value);info.textContent=files.length+' sách được chọn.';}
  input.onchange=()=>choose(input.files);
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('over');};
  drop.ondragleave=()=>drop.classList.remove('over');
  drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');choose(e.dataTransfer.files);};
  const send=button('Gửi sách',async()=>{
    send.disabled=true;
    try{
      if(!navigator.onLine)throw new Error('Cần Internet để ghép nối.');
      await sendBooks(code.value,files,message=>info.textContent=message);
    }catch(error){info.textContent=errorText(error);}
    finally{send.disabled=false;}
  });
  send.className='primary';
  section.append(text('Bật Nạp Wi‑Fi trên iPhone và giữ ReadBox mở đến khi gửi xong.'),field('Mã nhận',code),drop,send,info);
}
function setup(){
  const address=new URL(window.location.href);
  if(address.searchParams.has('gui-sach')){
    setupSender(new URLSearchParams(address.hash.slice(1)).get('ma') ?? '');
    return;
  }
  $('import').onclick=()=>$('local-files').click();
  $('local-files').onchange=async event=>{
    try{const count=await importBooks(Array.from(event.target.files));notify(count?'Đã thêm '+count+' sách.':'Không tìm thấy tệp sách được hỗ trợ.');}
    catch(error){notify('Không lưu được sách. '+errorText(error));}
    finally{event.target.value='';}
  };
  $('search').oninput=renderLibrary;
  $('back').onclick=exitReader;
  $('settings').onclick=voiceDialog;
  $('wifi').onclick=wifiPanel;
  $('audio-settings').onclick=voiceDialog;
  $('try-book').onclick=async()=>{
    const example=new File(['Chuyến tàu sớm\n\nTrời vừa hửng khi đoàn tàu rời ga. Qua khung cửa, những mái nhà thấp dần nhường chỗ cho cánh đồng xanh.\n\nMai mở cuốn sổ tay. Cô định viết về nơi mình sắp đến, rồi đổi ý và ghi lại một điều nhỏ vừa nhìn thấy: sương còn đọng trên hàng rào, lấp lánh khi nắng chiếu qua.\n\nĐoàn tàu đi thêm một đoạn. Cô cất bút và lắng nghe tiếng bánh xe đều đều.'], 'Chuyến tàu sớm.txt',{type:'text/plain'});
    try{await importBooks([example]);const added=library.filter(book=>book.name===example.name).sort((a,b)=>b.added-a.added)[0];await openBook(added);}catch(error){notify(errorText(error));}
  };
  $('appearance').onclick=appearanceDialog;
  $('night').onclick=()=>void applyAppearance(isNightTheme(settings.theme) ? settings.dayTheme : settings.nightTheme);
  $('toc').onclick=()=>['pdf','cbz'].includes(extension(current?.name ?? '')) ? jumpDialog() : tocDialog();
  $('seek').onchange=async event=>{
    if(!reader)return;
    stopVoice();
    try{await reader.show(Number(event.target.value)-1);updateNav();flushProgress();}
    catch(error){notify(errorText(error));}
  };
  $('listen').onclick=()=>void listen();
  $('reader-export').onclick=()=>{if(current)void exportBook(current);};
  $('prev').onclick=()=>void moveReader(-1);
  $('next').onclick=()=>void moveReader(1);
  $('jump').onclick=jumpDialog;
  $('segment-back').onclick=()=>void advance(-1);
  $('segment-next').onclick=()=>void advance(1);
  $('pause').onclick=()=>void togglePause();
  $('stop').onclick=stopVoice;
  window.addEventListener('pagehide',flushProgress);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flushProgress();});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.error);
  refreshLibrary().catch(error=>notify('Không mở được thư viện. '+errorText(error)));
}
setup();
