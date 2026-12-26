const T=process.env.TRAVELPAYOUTS_TOKEN,B='https://api.travelpayouts.com/';
const get=async(p,q)=>{const u=new URL(p,B);u.search=new URLSearchParams({origin:'YTO',currency:'cad',market:'ca',...q});const r=await fetch(u,{headers:{'X-Access-Token':T}});const b=await r.json().catch(()=>null);await new Promise(r=>setTimeout(r,120));
 const a=Object.values(b?.data??{});return{s:r.status,e:b?.error??b?.message,a}};
const dep=t=>(t.departure_at??t.depart_date??'').slice(0,10),ret=t=>(t.return_at??t.return_date??'').slice(0,10);
for(const [c,min] of [['NYC',3],['CUN',3],['LON',7],['LIS',7],['DEL',10]]){
 const all=new Set(),m='2027-02';const show=(n,rs)=>{const s=new Set(rs.flatMap(r=>r.a).filter(t=>ret(t)&&(Date.parse(ret(t))-Date.parse(dep(t)))/864e5>=min).map(t=>dep(t)+ret(t)));const before=all.size;s.forEach(x=>all.add(x));console.log(c,n,'req',rs.length,'status',[...new Set(rs.map(r=>r.s+(r.e?':'+r.e:'')))].join('|').slice(0,120),'raw',rs.reduce((x,r)=>x+r.a.length,0),'pairs',s.size,'new',all.size-before);return s};
 const V='aviasales/v3/',d={destination:c,departure_at:m};
 const g=show('grouped dep',[await get(V+'grouped_prices',{...d,group_by:'departure_at',min_trip_duration:min,max_trip_duration:60})]);
 show('dates',[await get(V+'prices_for_dates',{...d,one_way:false,limit:1000,sorting:'price',unique:false})]);
 show('dates+ret month',[await get(V+'prices_for_dates',{...d,return_at:m,one_way:false,limit:1000}),await get(V+'prices_for_dates',{...d,return_at:'2027-03',one_way:false,limit:1000})]);
 show('grouped ret',[await get(V+'grouped_prices',{...d,group_by:'return_at',min_trip_duration:min,max_trip_duration:60})]);
 let rs=[];for(let n=min;n<=min+21;n++)rs.push(await get(V+'grouped_prices',{...d,group_by:'departure_at',min_trip_duration:n,max_trip_duration:n}));show('each stay length',rs);
 rs=[];for(const x of [...g].slice(0,8))rs.push(await get(V+'grouped_prices',{destination:c,departure_at:x.slice(0,10),group_by:'return_at',min_trip_duration:min,max_trip_duration:60}));show('per dep day by return',rs);
 rs=[];for(const x of [...g].slice(0,8))rs.push(await get(V+'prices_for_dates',{destination:c,departure_at:x.slice(0,10),one_way:false,limit:1000}));show('per dep day dates',rs);
 show('latest month',[await get(V+'get_latest_prices',{destination:c,beginning_of_period:m+'-01',period_type:'month',one_way:false,limit:1000,page:1,sorting:'price',trip_class:0})]);
 show('no market',[await get(V+'prices_for_dates',{...d,one_way:false,limit:1000,market:'us'})]);
 show('week matrix',[await get('v2/prices/week-matrix',{destination:c,depart_date:'2027-02-10',return_date:'2027-02-'+(10+Math.max(min,7)),show_to_affiliates:true})]);
 console.log(c,'TOTAL',all.size,'departures',new Set([...all].map(x=>x.slice(0,10))).size);
}
