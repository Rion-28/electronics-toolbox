"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const config = window.BINGO_CONFIG || {};
  const online = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config.url || "") &&
    (/^sb_publishable_/.test(config.publishableKey || "") || /^eyJ/.test(config.publishableKey || ""));
  const uuid = () => crypto.randomUUID();
  const roomCode = () => uuid().replace(/-/g, "").slice(0, 8).toUpperCase();
  const rand = n => { const limit = Math.floor(2**32/n)*n; let x; do {x=crypto.getRandomValues(new Uint32Array(1))[0];}while(x>=limit); return x%n; };
  const shuffled = arr => { arr = [...arr]; for (let i=arr.length-1;i>0;i--){const j=rand(i+1); [arr[i],arr[j]]=[arr[j],arr[i]];} return arr; };
  const numbers = Array.from({length:75},(_,i)=>i+1);
  const lines = [...Array.from({length:5},(_,r)=>Array.from({length:5},(_,c)=>r*5+c)),...Array.from({length:5},(_,c)=>Array.from({length:5},(_,r)=>r*5+c)),[0,6,12,18,24],[4,8,12,16,20]];
  function makeCard(){
    const cols=Array.from({length:5},(_,c)=>shuffled(numbers.slice(15*c,15*c+15)).slice(0,5));
    return Array.from({length:25},(_,i)=>i===12?0:cols[i%5][Math.floor(i/5)]);
  }
  function cardStatus(card, drawn){
    const hits=new Set([0,...drawn]), wins=new Set(), reach=new Set();
    let count=0;
    for(const line of lines){ const missing=line.filter(i=>!hits.has(card[i]));
      if(!missing.length){count++; line.forEach(i=>wins.add(i));}
      else if(missing.length===1)reach.add(missing[0]);
    }
    return {count,wins,reach,hits};
  }
  const read = key => {try{return JSON.parse(localStorage.getItem(key));}catch{return null;}};
  const write = (key,value) => {localStorage.setItem(key,JSON.stringify(value));};
  const localKey = code => 'toolbox-bingo-demo-room:'+code;
  const sessionKey = (kind,code,mode) => 'toolbox-bingo:'+mode+':'+kind+':'+code;
  const lastHostKey = mode => 'toolbox-bingo:last-host:'+mode;
  const params=new URLSearchParams(location.search);
  let mode=params.has('demo')||!online?'demo':'online';
  if(params.has('room')&&!params.has('demo'))mode='online';
  let session=null, state=null, timer=null, busy=false, requestGeneration=0, lastRender="";
  const demo = {
    async create(){let code; do{code=roomCode();}while(read(localKey(code)));
      const token=uuid(); write(localKey(code),{code,host:token,drawn:[],phase:'waiting',players:[]});return {code,token};},
    async join(code,token,name){
      const g=read(localKey(code)); if(!g)throw Error('ルームが見つかりません。');
      if(g.players.some(p=>p.token===token))return {code,token};
      if(g.phase!=='waiting')throw Error('参加受付は終了しました。');
      if(g.players.length>=150)throw Error('満員です。');
      if(g.players.some(p=>p.name.toLowerCase()===name.toLowerCase()))throw Error('そのニックネームは使われています。');
      let card;do{card=makeCard();}while(g.players.some(p=>String(p.card)===String(card)));
      g.players.push({token,name,card,bingo_at:null,reach:false}); write(localKey(code),g);return {code,token};
    },
    async snapshot(code,token){
      const g=read(localKey(code));if(!g)throw Error('ルームが見つかりません。');
      const host=g.host===token,p=g.players.find(p=>p.token===token);if(!host&&!p)throw Error('参加情報が見つかりません。');
      return {code,phase:g.phase,drawn:g.drawn,total:g.players.length,reach_count:g.players.filter(p=>p.reach&&p.bingo_at===null).length,win_count:g.players.filter(p=>p.bingo_at!==null).length,role:host?'host':'player',
        ...(host?{players:g.players.map(({name,bingo_at,reach})=>({name,bingo_at,reach}))}:{player:{name:p.name,card:p.card,bingo_at:p.bingo_at,reach:p.reach}})};
    },
    async draw(code,token,expected){
      const g=read(localKey(code));if(!g||g.host!==token)throw Error('主催者のみ操作できます。');
      if(g.drawn.length!==expected)return;
      if(g.phase==='finished')throw Error('抽選は終了しました。');
      const pool=numbers.filter(n=>!g.drawn.includes(n));if(!pool.length)return;
      g.drawn.push(pool[rand(pool.length)]);g.phase=g.drawn.length===75?'finished':'running';
      for(const p of g.players){const s=cardStatus(p.card,g.drawn);if(s.count&&p.bingo_at===null)p.bingo_at=g.drawn.length;p.reach=!s.count&&s.reach.size>0;}
      write(localKey(code),g);
    },
    async finish(code,token){const g=read(localKey(code));if(!g||g.host!==token)throw Error('主催者のみ操作できます。');g.phase='finished';write(localKey(code),g);}
  };
  async function rpc(name,body){
    if(!online)throw Error('オンライン接続はまだ設定されていません。');
    const headers={'Content-Type':'application/json',apikey:config.publishableKey};
    if(config.publishableKey.startsWith('eyJ'))headers.Authorization='Bearer '+config.publishableKey;
    const res=await fetch(config.url.replace(/\/$/,'')+'/rest/v1/rpc/toolbox_bingo_'+name,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
    const data=await res.json().catch(()=>null);
    if(!res.ok)throw Error(data?.message?.startsWith('BINGO:')?data.message.slice(6):'サーバーに接続できません。設定と通信環境を確認してください。');
    return data;
  }
  const remote={
    create:(passcode)=>rpc('create',{p_passcode:passcode}),
    join:(code,token,name)=>rpc('join',{p_code:code,p_token:token,p_name:name}),
    snapshot:(code,token)=>rpc('snapshot',{p_code:code,p_token:token}),
    draw:(code,token,expected)=>rpc('draw',{p_code:code,p_token:token,p_expected:expected}),
    finish:(code,token)=>rpc('finish',{p_code:code,p_token:token})
  };
  function api(){return mode==='demo'?demo:remote;}
  function showError(msg){$('alert').textContent=msg;$('alert').hidden=!msg;}
  function setMode(value){
    mode=value;
    $('online-mode').setAttribute('aria-pressed',String(mode==='online'));
    $('demo-mode').setAttribute('aria-pressed',String(mode==='demo'));
    $('mode-note').textContent=mode==='demo'?'お試し：同じ端末・ブラウザの複数タブだけで同期します。別端末とは通信しません。':online?'ルーム番号を共有すれば、別端末から参加できます。':'オンライン機能は未接続です。データベース設定が必要です。お試しモードで動作を確認できます。';
    $('pass-wrap').hidden=mode==='demo';
    $('passcode').required=mode==='online'&&online;
    $('join').disabled=busy||(mode==='online'&&!online);
    $('create').disabled=$('join').disabled;
    $('resume-host').hidden=!read(lastHostKey(mode));
    $('resume-host').disabled=$('join').disabled;
    showError('');
  }
  function setBusy(value){
    busy=value;
    $('create').disabled=$('join').disabled=value||(mode==='online'&&!online);
    $('online-mode').disabled=$('demo-mode').disabled=$('resume-host').disabled=value;
    $('draw').disabled=value||!state||state.phase==='finished';
    $('finish').disabled=value||!state||state.phase==='finished';
  }
  function newUrl(code,kind){
    const url=new URL(location.href);url.search='';url.hash='';
    if(mode==='demo')url.searchParams.set('demo','1');
    if(kind==='host')url.hash='host='+code;
    else url.searchParams.set('room',code);
    return url;
  }
  function activate(data,role){
    session={code:data.code,token:data.token,role};state=null;lastRender="";
    requestGeneration++;clearTimeout(timer);
    write(sessionKey(role,data.code,mode),data.token);
    if(role==='host')write(lastHostKey(mode),data.code);
    history.replaceState(null,'',newUrl(data.code,role));
    $('landing').hidden=true;$('game').hidden=false;$('host-view').hidden=true;$('player-view').hidden=true;
    $('room-code').textContent=data.code;$('role-tag').textContent=role==='host'?'主催者':'参加者';
    $('connection').textContent='接続中…';showError('');
    refresh();
  }
  async function refresh(){
    if(!session)return;
    clearTimeout(timer);
    const generation=++requestGeneration, s=session;
    try{
      const data=await api().snapshot(s.code,s.token);
      if(generation!==requestGeneration||session!==s)return;
      if(!state)showError('');
      state=data;
      $('connection').textContent=mode==='demo'?'お試しモード':'同期済み';
      $('connection').dataset.state='ok';
      const key=JSON.stringify(data);if(key!==lastRender){render(data);lastRender=key;}
    }catch(error){
      if(generation!==requestGeneration||session!==s)return;
      $('connection').textContent='再接続中';$('connection').dataset.state='bad';
      if(!state)showError(error.message||'通信に失敗しました。');
    }finally{
      if(generation===requestGeneration&&session===s)timer=setTimeout(refresh,document.hidden?9000:2700+rand(600));
    }
  }
  function element(tag,cls,txt){const el=document.createElement(tag);if(cls)el.className=cls;if(txt!==undefined)el.textContent=txt;return el;}
  function badge(text,cls){return element('span','status-pill '+(cls||''),text);}
  function render(g){
    const drawn=g.drawn, latest=drawn.at(-1), callSet=new Set(drawn);
    $('host-view').hidden=g.role!=='host';$('player-view').hidden=g.role!=='player';
    $('phase').textContent={waiting:'参加受付中',running:'抽選中',finished:'抽選終了'}[g.phase];
    $('ball').textContent=latest??'—';$('progress-text').textContent=drawn.length+' / 75 球';
    $('progress').style.width=(100*drawn.length/75)+'%';
    $('total').textContent=g.total;$('reach-count').textContent=g.reach_count;$('win-count').textContent=g.win_count;
    $('history-count').textContent=drawn.length+'個';
    $('history').replaceChildren(...numbers.map(n=>element('div','past-number'+(callSet.has(n)?' called':'')+(n===latest?' latest':''),n)));
    if(g.role==='host'){
      $('draw').disabled=busy||g.phase==='finished';
      $('finish').disabled=busy||g.phase==='finished';
      $('draw').textContent=g.phase==='waiting'?'最初の番号を抽選':'次の番号を抽選';
      $('join-state').textContent=g.phase==='waiting'?'参加受付中':'受付終了';
      $('invite').value=newUrl(g.code,'player').href;
      $('invite-note').textContent=mode==='demo'?'同じブラウザの別タブでこのリンクを開いてください。':'このURLを共有すると、ルーム番号が自動入力されます。';
      $('roster-count').textContent=g.players.length+'人';
      const list=[...g.players].sort((a,b)=>(a.bingo_at??999)-(b.bingo_at??999)||Number(b.reach)-Number(a.reach)||a.name.localeCompare(b.name,'ja'));
      const rows=list.map((p,i)=>{
        const rank=p.bingo_at==null?'—':String(list.findIndex(q=>q.bingo_at===p.bingo_at)+1)+'位';
        const row=element('div','roster-line');row.append(element('span','rank',rank),element('span','roster-name',p.name),badge(p.bingo_at!=null?'ビンゴ · '+p.bingo_at+'球目':p.reach?'リーチ':'参加中',p.bingo_at!=null?'win':p.reach?'reach':''));return row;
      });
      $('roster').replaceChildren(...(rows.length?rows:[element('p','empty','参加者を待っています。')]));
    }else{
      const p=g.player,s=cardStatus(p.card,drawn);
      $('player-name').textContent=p.name;
      $('badge').className='status-pill '+(s.count?'win':s.reach.size?'reach':'');
      $('badge').textContent=s.count?'BINGO!':s.reach.size?'リーチ！':'参加中';
      const cols=[...'BINGO'].map(l=>element('div','letter',l));
      const cells=p.card.map((n,i)=>element('div','cell'+(!n?' free':'')+(s.hits.has(n)?' hit':'')+(s.wins.has(i)?' winner':'')+(!s.count&&s.reach.has(i)?' reach':''),n||'FREE'));
      $('board').replaceChildren(...cols,...cells);
      $('hit-count').textContent=p.card.filter(n=>n&&callSet.has(n)).length+' / 24 マーク';
      $('line-count').textContent=s.count+' ライン';
    }
  }
  async function handle(fn){if(busy)return;setBusy(true);showError('');try{await fn();}catch(e){showError(e.message||'エラーが発生しました。');}finally{setBusy(false);}}
  $('online-mode').onclick=()=>setMode('online');$('demo-mode').onclick=()=>setMode('demo');
  $('join-form').onsubmit=e=>{e.preventDefault();handle(async()=>{
    const code=$('room').value.trim().toUpperCase(), name=$('nickname').value.trim();
    if(!/^[0-9A-F]{8}$/.test(code)||!name||name.length>24)throw Error('ルーム番号とニックネームを確認してください。');
    const key=sessionKey('player',code,mode),token=read(key)||uuid();write(key,token);
    const result=await api().join(code,token,name);activate(result,'player');
  });};
  $('create-form').onsubmit=e=>{e.preventDefault();handle(async()=>{const result=await api().create($('passcode').value.trim());$('passcode').value='';activate(result,'host');});};
  $('resume-host').onclick=()=>{const code=read(lastHostKey(mode)),token=read(sessionKey('host',code,mode));if(token)activate({code,token},'host');};
  $('draw').onclick=()=>handle(async()=>{if(!state||!session)return;await api().draw(session.code,session.token,state.drawn.length);await refresh();});
  $('finish').onclick=()=>{if(!confirm('このルームの抽選を終了しますか？'))return;handle(async()=>{await api().finish(session.code,session.token);await refresh();});};
  $('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('invite').value);$('copy').textContent='コピー済み';setTimeout(()=>{$('copy').textContent='コピー';},1500);}catch{$('invite').focus();$('invite').select();showError('リンクを選択しました。手動でコピーしてください。');}};
  $('leave').onclick=()=>{if(busy)return;requestGeneration++;clearTimeout(timer);session=null;state=null;lastRender="";$('game').hidden=true;$('landing').hidden=false;const url=new URL(location.href);url.hash='';url.search='';history.replaceState(null,'',url);setMode(mode);};
  addEventListener('storage',e=>{if(mode==='demo'&&session&&e.key===localKey(session.code))refresh();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&session)refresh();});
  const hostCode=location.hash.match(/^#host=([0-9A-F]{8})$/i)?.[1]?.toUpperCase();
  const playerCode=params.get('room')?.toUpperCase(); if(playerCode)$('room').value=playerCode;
  setMode(mode);
  if(mode==='demo'||online){
    const kind=hostCode?'host':'player',code=hostCode||playerCode;
    if(code&&/^[0-9A-F]{8}$/.test(code)){const token=read(sessionKey(kind,code,mode));if(token)activate({code,token},kind);}
  }
})();
