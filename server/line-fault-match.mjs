// Pure matcher shared with docs/line-fault-photos.gs. Keep the two copies aligned.
export function scoreMachine(text, machine){
 const name=String(machine?.name||'').trim();
 const id=String(machine?.id||'').trim();
 let score=0;
 if(name&&text.includes(name))score+=name.length>=5?100+name.length:20+name.length;
 else{
  const bare=name.replace(/\s*#\d+.*$/,'').trim();
  if(bare&&bare!==name&&bare.length>=2&&text.includes(bare))score+=bare.length>=4?40+bare.length:12+bare.length;
 }
 for(const tag of name.match(/#\d+/g)||[])if(hasTag(text,tag))score+=80;
 if(id&&text.includes(id))score+=60;
 return score;
}

function hasTag(text, tag){
 const n=tag.slice(1);
 return new RegExp('(?:^|[^\\d])#'+n+'(?!\\d)').test(text);
}

export function pickMachine(text, machines){
 const ranked=(machines||[]).map(machine=>({machine,score:scoreMachine(text,machine)})).filter(row=>row.score>0)
  .sort((a,b)=>b.score-a.score||String(b.machine.name||'').length-String(a.machine.name||'').length);
 if(!ranked.length)return {status:'none',options:[]};
 if(ranked.length>1&&ranked[0].score-ranked[1].score<=15)return {status:'ambiguous',options:ranked.slice(0,4).map(row=>row.machine)};
 return {status:'one',machine:ranked[0].machine,options:[ranked[0].machine]};
}

export function parseFaultDate(text, today){
 const iso=/(\d{4})-(\d{2})-(\d{2})/.exec(text);
 if(iso){
  const date=iso[1]+'-'+iso[2]+'-'+iso[3];
  if(Number(iso[2])>=1&&Number(iso[2])<=12&&Number(iso[3])>=1&&Number(iso[3])<=31)return {date:date>today?today:date,raw:iso[0]};
 }
 const md=/(^|[^\d])(\d{1,2})\/(\d{1,2})(?!\d)/.exec(text);
 if(md){
  const month=Number(md[2]),day=Number(md[3]);
  if(month>=1&&month<=12&&day>=1&&day<=31){
   const year=Number(String(today).slice(0,4));
   let date=year+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
   if(date>today)date=(year-1)+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
   return {date,raw:md[2]+'/'+md[3]};
  }
 }
 return {date:today,raw:''};
}

export function faultIssue(text, machine, dateRaw){
 let rest=String(text||'').replace(/^\s*故障\s*/,'');
 if(dateRaw)rest=rest.replace(dateRaw,' ');
 if(machine?.name&&rest.includes(machine.name))rest=rest.replace(machine.name,' ');
 else if(machine?.name){
  const bare=String(machine.name).replace(/\s*#\d+.*$/,'').trim();
  if(bare&&bare.length>=4&&rest.includes(bare))rest=rest.replace(bare,' ');
 }
 for(const tag of String(machine?.name||'').match(/#\d+/g)||[])rest=rest.replace(tag,' ');
 if(machine?.id)rest=rest.replace(machine.id,' ');
 rest=rest.replace(/\s+/g,' ').trim();
 return rest||'（LINE 回報）';
}

export function parseFaultText(text, machines, today){
 const picked=pickMachine(text, machines);
 const when=parseFaultDate(text, today);
 if(picked.status!=='one')return {status:picked.status,options:picked.options,date:when.date};
 return {status:'one',machine:picked.machine,date:when.date,issue:faultIssue(text,picked.machine,when.raw)};
}
