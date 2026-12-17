import { zipSync, strToU8 } from 'fflate';

export function archive(files:Record<string,string>){
  return zipSync(Object.fromEntries(Object.entries(files).map(([path,text])=>[path,strToU8(text)])));
}
export function docx(){
  return archive({'word/document.xml':'<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>访谈笔记</w:t></w:r></w:p><w:p><w:r><w:t>确认数据来源与授权范围。</w:t></w:r></w:p></w:body></w:document>'});
}
export function xlsx(){
  return archive({'xl/sharedStrings.xml':'<sst><si><t>读者访谈</t></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>2+3</f><v>5</v></c><c r="C1" t="inlineStr"><is><t>已确认</t></is></c></row></sheetData></worksheet>'});
}
// A one-page ASCII PDF generated locally with exact stream and cross-reference offsets.
export function pdf(blank=false) {
  const body=blank?'q Q':'BT /F1 12 Tf 72 650 Td (forme project brief) Tj ET';
  const objects=[
    '<</Type /Catalog /Pages 2 0 R>>',
    '<</Type /Pages /Count 1 /Kids [3 0 R]>>',
    '<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>',
    '<</Length '+body.length+'>>\nstream\n'+body+'\nendstream',
    '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>',
  ];
  let content='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((value,i)=>{
    xref+=String(content.length).padStart(10,'0')+' 00000 n \n';
    content+=(i+1)+' 0 obj\n'+value+'\nendobj\n';
  });
  return strToU8(content+xref+'trailer\n<</Size 6 /Root 1 0 R>>\nstartxref\n'+content.length+'\n%%EOF\n');
}
