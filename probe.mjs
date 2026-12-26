const T=process.env.TRAVELPAYOUTS_TOKEN,V='https://api.travelpayouts.com/aviasales/v3/';
const get=async(p,q)=>{const u=new URL(p,V);u.search=new URLSearchParams({currency:'cad',market:'ca',...q});const r=await fetch(u,{headers:{'X-Access-Token':T}});const b=await r.json().catch(()=>null);if(!b?.success)console.log('  !',r.status,b?.error);return Object.values(b?.data??{})};
const ms=['2027-01','2027-02','2027-03','2027-04','2027-05','2027-06','2027-07'];
const d=t=>(t.departure_at||'').slice(0,10),day=864e5;
const all=async f=>(await Promise.all(ms.map(f))).flat();
const min=(l)=>{const m=new Map();for(const t of l)if(!t.return_at&&!(m.get(d(t))?.price<=t.price))m.set(d(t),t);return m};
let once=0;
for(const [c,n,air] of [['NYC',3,'LGA'],['CUN',3,'CUN'],['LON',7,'LHR'],['LIS',7,'LIS'],['PAR',7,'CDG'],['DEL',10,'DEL'],['TYO',10,'HND'],['YVR',3,'YVR'],['MIA',3,'MIA'],['BOG',10,'BOG']]){
 const rt=await all(m=>get('prices_for_dates',{origin:'YTO',destination:c,departure_at:m,one_way:false,limit:1000,sorting:'price'}));
 const rt2=(await Promise.all(['YYZ','YTZ','YHM'].flatMap(o=>[c,air].map(x=>all(m=>get('prices_for_dates',{origin:o,destination:x,departure_at:m,one_way:false,limit:1000,sorting:'price'})))))).flat();
 const pr=l=>new Set(l.filter(t=>t.return_at&&(Date.parse(t.return_at.slice(0,10))-Date.parse(d(t)))/day>=n).map(t=>d(t)+t.return_at.slice(0,10)));
 const a=pr(rt),b=pr(rt2);
 const both=async(o,x)=>min([...(await all(m=>get('prices_for_dates',{origin:o,destination:x,departure_at:m,one_way:true,limit:1000,sorting:'price'}))),...(await all(m=>get('grouped_prices',{origin:o,destination:x,departure_at:m,group_by:'departure_at'})))]);
 const out=await both('YTO',c),back=await both(c,'YTO');
 let combos=0;const per=[];for(const x of out.keys()){let k=0;for(const y of back.keys()){const g=(Date.parse(y)-Date.parse(x))/day;if(g>=n&&g<=60)k++}combos+=k;per.push(k)}
 const deps=new Set([...a].map(s=>s.slice(0,10)));let cover=0;for(const x of deps)for(const y of back.keys()){const g=(Date.parse(y)-Date.parse(x))/day;if(g>=n&&g<=60)cover++}
 const low=m=>[...m.values()].map(t=>t.price).sort((p,q)=>p-q);const med=l=>l[l.length>>1];
 console.log(c,'RT pairs',a.size,'by airport adds',[...b].filter(x=>!a.has(x)).length,'| one-way out days',out.size,'back days',back.size,'combos',combos,'return days per out',(combos/(out.size||1)).toFixed(1),'| cheapest RT',low(new Map(rt.filter(t=>t.return_at).map((t,i)=>[i,t])))[0],'min out',low(out)[0],'min back',low(back)[0],'med',med(low(out)),med(low(back)));
 if(!once++&&back.size)console.log('SAMPLE',JSON.stringify([...back.values()][0]));
}
