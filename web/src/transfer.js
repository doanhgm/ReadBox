import { Peer } from 'peerjs';
import { extension, extensions } from './storage.js';

const prefix='readbox-v1-';
const maxFileSize = 200 * 1024 * 1024;
const chunkSize = 64 * 1024;
const allowedFile = ({name,size}) => typeof name === 'string' && name.length <= 255 && !/[\\/\x00-\x1f]/.test(name)
  && extensions.includes(extension(name)) && Number.isInteger(size) && size > 0 && size <= maxFileSize;

const makeCode = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), x=>'23456789abcdefghjkmnpqrstuvwxyz'[x % 30]).join('');

function openPeer(id) {
  const peer = id ? new Peer(id,{secure:true}) : new Peer({secure:true});
  const ready=new Promise((resolve,reject)=>{
    let timer=setTimeout(()=>{peer.destroy();reject(new Error('Dịch vụ kết nối chưa phản hồi.'));},12000);
    peer.once('open',()=>{clearTimeout(timer); resolve();});
    peer.on('error',error=>{clearTimeout(timer);reject(error);});
  });
  return {peer,ready};
}
function messageFrom(connection,types,timeout=15000) {
  return new Promise((resolve,reject)=>{
    function clean() {
      clearTimeout(timer);
      connection.off('data',data);
      connection.off('error',fail);
      connection.off('close',fail);
    }
    const fail=()=>{clean();reject(new Error('Phiên gửi sách đã đóng.'));};
    const data=message=>{if (!types.includes(message?.type)) return; clean(); resolve(message);};
    const timer=setTimeout(()=>{clean();reject(new Error('Không nhận được phản hồi từ thiết bị kia.'));},timeout);
    connection.on('data',data);
    connection.on('error',fail);
    connection.on('close',fail);
  });
}

export function receiveBooks({ask,onFile,onStatus}) {
  const code=makeCode();
  const {peer,ready}=openPeer(prefix+code);
  let active=null;
  let closed=false;
  peer.on('connection',connection => {
    if (closed || active) { connection.on('open',()=>connection.close()); return; }
    active=connection;
    let accepted=false, pending, saving=false;
    connection.on('data',async message =>{
      if(closed || !message || typeof message !== 'object') return;
      if(message.type==='hello' && !accepted){
        accepted=await ask();
        if(closed || !connection.open) return;
        connection.send({type:accepted?'ok':'no'});
        if(!accepted) setTimeout(()=>connection.close(),300);
      }
      if(!accepted) return;
      if(message.type==='start'){
        if(pending || saving || !allowedFile(message)){connection.send({type:'file-error'});return;}
        pending={name:message.name,size:message.size,chunks:[],received:0};
        connection.send({type:'file-ready'});
      }
      if(message.type==='chunk' && pending){
        if(!(message.bytes instanceof ArrayBuffer) || !message.bytes.byteLength || message.bytes.byteLength > chunkSize ||
           pending.received+message.bytes.byteLength > pending.size){connection.close();return;}
        pending.chunks.push(message.bytes);
        pending.received+=message.bytes.byteLength;
        onStatus('Đang nhận '+pending.name+' · '+Math.round(100*pending.received/pending.size)+'%');
      }
      if(message.type==='end' && pending){
        const file=pending;
        pending=null;
        saving=true;
        try {
          if(file.received !== file.size) throw new Error('File nhận chưa hoàn chỉnh.');
          await onFile(new File(file.chunks,file.name));
          if(connection.open) connection.send({type:'file-done'});
          onStatus('Đã lưu '+file.name);
        }catch(error){
          if(connection.open) connection.send({type:'file-error'});
          onStatus(error.message);
        }finally{saving=false;}
      }
    });
    connection.on('close',()=>{active=null;});
    connection.on('error',()=>{active=null;onStatus('Kết nối bị gián đoạn.');});
  });
  return {code,ready,close(){closed=true;peer.destroy();}};
}

export async function sendBooks(code,files,onStatus) {
  code=code.trim().toLowerCase().replace(/\s/g,'');
  if(!/^[a-z2-9]{10}$/.test(code)) throw new Error('Mã nhận cần đủ 10 ký tự.');
  if(!files.length) throw new Error('Chọn ít nhất một sách.');
  const invalid=files.find(file=>!allowedFile(file));
  if(invalid) throw new Error('File không hỗ trợ hoặc vượt 200 MB: '+invalid.name);
  const {peer,ready}=openPeer();
  try{
    await ready;
    const connection=peer.connect(prefix+code,{reliable:true,serialization:'binary'});
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Không kết nối được với mã này.')),14000);
      const fail=()=>{clearTimeout(timer);reject(new Error('Mã hết hạn hoặc thiết bị nhận chưa mở ReadBox.'));};
      peer.once('error',fail);
      connection.once('error',fail);
      connection.once('open',()=>{clearTimeout(timer);resolve();});
    });
    const accept=messageFrom(connection,['ok','no'],45000);
    connection.send({type:'hello'});
    onStatus('Chờ xác nhận trên thiết bị nhận…');
    if((await accept).type!=='ok') throw new Error('Thiết bị nhận đã từ chối.');
    for(const file of files){
      const readyFile=messageFrom(connection,['file-ready','file-error']);
      connection.send({type:'start',name:file.name,size:file.size});
      if((await readyFile).type!=='file-ready') throw new Error('Thiết bị nhận từ chối '+file.name);
      for(let offset=0;offset<file.size;offset+=chunkSize){
        const start=performance.now();
        while(connection.dataChannel.bufferedAmount>1024*1024){
          if(!connection.open || performance.now()-start>15000) throw new Error('Kết nối bị gián đoạn.');
          await new Promise(r=>setTimeout(r,25));
        }
        connection.send({type:'chunk',bytes:await file.slice(offset,offset+chunkSize).arrayBuffer()});
        onStatus('Đang gửi '+file.name+' · '+Math.round(100*offset/file.size)+'%');
      }
      const done=messageFrom(connection,['file-done','file-error'],45000);
      connection.send({type:'end'});
      if((await done).type!=='file-done') throw new Error('Không lưu được '+file.name+' trên thiết bị nhận.');
    }
    onStatus('Đã gửi ' + files.length + ' sách.');
  }finally{peer.destroy();}
}
