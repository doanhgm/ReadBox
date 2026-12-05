import { TtsSession } from '@mintplex-labs/piper-tts-web';

const localPath = file => new URL('../voice/' + file, self.location.href).href;
let session;
let ready;
function getSession() {
  if (!session) {
    session = TtsSession.create({
      voiceId:'vi_VN-vais1000-medium',
      wasmPaths:{onnxWasm:localPath(''),piperData:localPath('piper_phonemize.data'),piperWasm:localPath('piper_phonemize.wasm')},
      progress:({loaded,total})=>postMessage({type:'progress',loaded,total}),
    }).catch(error => { session = null; throw error; });
  }
  return session;
}
self.onmessage = async ({data:{id,text,prepare}}) => {
  try {
    if (prepare) {
      ready ??= getSession().then(engine => engine.predict('Xin chào. Giọng đọc ReadBox đã sẵn sàng.'));
      const audio = await ready;
      postMessage({id,audio});
    } else {
      if (ready) await ready;
      const audio = await (await getSession()).predict(text);
      postMessage({id,audio});
    }
  } catch(error) {
    ready = null;
    postMessage({id,error:error?.message ?? String(error)});
  }
};
