const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const nodes=new Map(),storage=new Map();
function el(){return {hidden:false,disabled:false,dataset:{},style:{},value:'',textContent:'',setAttribute(){},append(){},replaceChildren(...children){this.children=children},focus(){},select(){}}}
const document={getElementById(key){if(!nodes.has(key))nodes.set(key,el());return nodes.get(key)},createElement:()=>el(),addEventListener(){}};
const context={document,window:{BINGO_CONFIG:{}},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},URL,URLSearchParams,location:{search:'',hash:'',href:'https://example.test/bingo.html'},history:{replaceState(){}},crypto:require('node:crypto').webcrypto,addEventListener(){},setTimeout:()=>1,clearTimeout(){},console};
vm.createContext(context);
vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'app.js'),'utf8').replace(/\}\)\(\);\s*$/,'globalThis.test={demo,cardStatus,makeCard,lines,render};})();'),context);
(async()=>{
const {demo,cardStatus,makeCard,render}=context.test;
const host=await demo.create(),names=Array.from({length:100},(_,i)=>'参加者'+(i+1));
const players=[];
for(const name of names)players.push(await demo.join(host.code,require('node:crypto').randomUUID(),name));
const s=await demo.snapshot(host.code,host.token);
assert.equal(s.total,100);const cards=new Set();
for(const p of players){const card=(await demo.snapshot(p.code,p.token)).player.card;assert.equal(card.length,25);assert.equal(card[12],0);assert.equal(new Set(card).size,25);assert(card.every((n,i)=>i===12||n>15*(i%5)&&n<=15*(i%5+1)));cards.add(String(card));}
assert.equal(cards.size,100);
await assert.rejects(demo.draw(host.code,players[0].token,0),/主催者/);
await demo.draw(host.code,host.token,0);
await demo.draw(host.code,host.token,0);
assert.equal((await demo.snapshot(host.code,host.token)).drawn.length,1);
await assert.rejects(demo.join(host.code,require('node:crypto').randomUUID(),'遅刻'),/終了/);
for(let i=1;i<75;i++)await demo.draw(host.code,host.token,i);
const result=await demo.snapshot(host.code,host.token);assert.equal(new Set(result.drawn).size,75);assert.equal(result.win_count,100);assert.equal(result.phase,'finished');assert(result.players.every(p=>p.bingo_at>0&&p.bingo_at<=75));
const p=await demo.snapshot(host.code,players[0].token);assert.equal(cardStatus(p.player.card,p.drawn).count,12);render(p);assert.equal(nodes.get('board').children.length,30);assert.equal(nodes.get('badge').textContent,'BINGO!');render(result);assert.equal(nodes.get('roster').children.length,100);
console.log('PASS: 100 distinct valid cards, 75 unique draws, host authorization, duplicate draw protection, registration close, bingo ranks, player + host rendering, 12 lines.');
})().catch(e=>{console.error(e);process.exit(1)})
