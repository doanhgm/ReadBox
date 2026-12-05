const voiceAssets = [
  'assets/voice-worker.js',
  'voice/piper_phonemize.data',
  'voice/piper_phonemize.wasm',
  'voice/ort-wasm-simd.wasm',
  'voice/ort-wasm.wasm',
];
const voiceCache = 'readbox-voice-runtime-v1';
let worker, requestId = 0;
const requests = new Map();
let progress = () => {};

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./assets/voice-worker.js',document.baseURI));
  worker.onmessage = ({data}) => {
    if (data.type === 'progress') return progress(data);
    const request = requests.get(data.id);
    if (!request) return;
    requests.delete(data.id);
    clearTimeout(request.timeout);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.audio);
  };
  worker.onerror = ({message}) => resetWorker(message || 'Không khởi động được giọng AI');
  return worker;
}
function resetWorker(message) {
  worker?.terminate();
  worker = null;
  for (const request of requests.values()) {
    clearTimeout(request.timeout);
    request.reject(new Error(message));
  }
  requests.clear();
}
function runVoice(data) {
  return new Promise((resolve,reject) => {
    const id = ++requestId;
    const timeout = setTimeout(()=>resetWorker('Giọng AI mất quá nhiều thời gian để xử lý.'),150000);
    requests.set(id,{resolve,reject,timeout});
    try { getWorker().postMessage({id,...data}); }
    catch(error) { clearTimeout(timeout); requests.delete(id); reject(error); }
  });
}
export const synthOffline = text => runVoice({text});
export async function prepareOffline(onProgress) {
  if (!navigator.onLine) throw new Error('Cần Internet để tải gói giọng đọc lần đầu.');
  if (!window.caches) throw new Error('Phiên bản iOS này chưa hỗ trợ bộ nhớ cần cho giọng AI offline.');
  if (!navigator.serviceWorker) throw new Error('Cần mở ReadBox qua HTTPS để lưu giọng đọc offline.');
  let timeout;
  const fallbackTimer = new Promise((_,reject)=>{ timeout=setTimeout(()=>reject(new Error('Chưa bật được chế độ offline. Tải lại ReadBox rồi thử lại.')),30000); });
  try { await Promise.race([navigator.serviceWorker.ready,fallbackTimer]); }
  finally { clearTimeout(timeout); }
  const cache = await caches.open(voiceCache);
  for (const [index,path] of voiceAssets.entries()) {
    onProgress('Đang lưu bộ máy đọc ' + (index+1) + '/' + voiceAssets.length + '…');
    const url = new URL(path,document.baseURI);
    if (!await cache.match(url)) {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Không tải được tệp giọng đọc ' + path);
      await cache.put(url,response);
    }
  }
  progress = ({loaded,total}) => onProgress(total ? 'Đang tải mô hình AI ' + Math.min(100,Math.round(100*loaded/total)) + '%' : 'Đã tải ' + (loaded/1048576).toFixed(0) + ' MB mô hình AI…');
  try {
    onProgress('Đang khởi tạo giọng tiếng Việt…');
    const audio = await runVoice({prepare:true});
    localStorage.setItem('readbox-offline-voice','ready');
    return audio;
  } finally {
    progress = () => {};
  }
}
export const offlineReady = () => localStorage.getItem('readbox-offline-voice') === 'ready';

let azureCredentials;
export function configureOnlineVoice(region,key) {
  const cleanRegion=region.trim().toLowerCase();
  if (!/^[a-z0-9]{3,30}$/.test(cleanRegion) || !key.trim()) throw new Error('Nhập vùng Azure Speech và khóa hợp lệ.');
  azureCredentials={region:cleanRegion,key:key.trim()};
}
export const onlineVoiceReady = () => Boolean(azureCredentials);
export async function synthOnline(voice,text,signal) {
  if (!azureCredentials || !navigator.onLine) throw new Error('Giọng online chưa kết nối.');
  const {region,key}=azureCredentials;
  const escape = value=>value.replace(/[<>&"']/g,char=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'})[char]);
  const response=await fetch('https://' + region + '.tts.speech.microsoft.com/cognitiveservices/v1',{
    method:'POST',signal,headers:{
      'Ocp-Apim-Subscription-Key':key,
      'Content-Type':'application/ssml+xml',
      'X-Microsoft-OutputFormat':'audio-24khz-48kbitrate-mono-mp3',
    },
    body:'<speak version="1.0" xml:lang="vi-VN"><voice name="' + voice + '">' + escape(text) + '</voice></speak>',
  });
  if(!response.ok) throw new Error('Dịch vụ giọng online trả về mã ' + response.status + '.');
  return response.blob();
}
