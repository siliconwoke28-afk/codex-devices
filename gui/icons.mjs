import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
const write=(file,data)=>fs.writeFile(path.join(import.meta.dirname,file),data);
const mark=(color,plate='')=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">'+plate+
  '<g stroke="'+color+'" fill="none" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">'+
  '<path d="M61 88H31a8 8 0 0 1-8-8V40a8 8 0 0 1 8-8h54a8 8 0 0 1 8 8v6M43 102h21M54 89v13"/>'+
  '<rect x="77" y="57" width="30" height="47" rx="7"/><path d="M91 94h2"/>'+
  '</g><circle cx="47" cy="59" r="10" stroke="'+color+'" stroke-width="7" fill="none"/></svg>');
const src=mark('#ffffff','<rect x="5" y="5" width="118" height="118" rx="28" fill="#106653"/>');
const raster=(svg,n)=>sharp(svg,{density:800}).resize(n,n).png().toBuffer();
await write('icon.png',await raster(src,160));
await write('menuTemplate.png',await raster(mark('black'),72));
const parts=[];
for(const [id,size] of Object.entries({icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024})){
  const b=await raster(src,size),head=Buffer.alloc(8);
  head.write(id);head.writeUInt32BE(8+b.length,4);parts.push(head,b);
}
const icns=Buffer.concat([Buffer.from('icns    '),...parts]);
icns.writeUInt32BE(icns.length,4);
await write('icon.icns',icns);
