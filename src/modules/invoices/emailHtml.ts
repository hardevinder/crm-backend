import sanitizeHtml from 'sanitize-html';
export const esc=(x:unknown)=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]||c));
export const substitute=(s:string,v:Record<string,string>,html=false)=>s.replace(/\{\{\s*(\w+)\s*\}\}/g,(_,k:string)=>Object.prototype.hasOwnProperty.call(v,k)?(html?esc(v[k]):v[k]):'');
export const subjectLine=(s:string,v:Record<string,string>)=>substitute(s,v).replace(/[\r\n]/g,' ').slice(0,191);
export function safeHtml(html:string){
 return sanitizeHtml(html,{
  allowedTags:['div','span','p','br','hr','h1','h2','h3','h4','h5','h6','table','thead','tbody','tfoot','tr','td','th','a','img','strong','b','em','i','u','s','ul','ol','li','blockquote','center','small','sup','sub','pre','code'],
  allowedAttributes:{'*':['style','align','valign','width','height','bgcolor','role','dir'],table:['cellpadding','cellspacing','border'],td:['colspan','rowspan'],th:['colspan','rowspan'],a:['href','title'],img:['src','alt','title']},
  allowedSchemes:['https','mailto','tel'],allowedSchemesByTag:{img:['https']},allowProtocolRelative:false,
  allowedStyles:{'*':{
    'color':[/^#[0-9a-f]{3,8}$/i,/^[a-z]{1,20}$/i,/^rgba?\([\d., %]+\)$/i],
    'background-color':[/^#[0-9a-f]{3,8}$/i,/^[a-z]{1,20}$/i,/^rgba?\([\d., %]+\)$/i],
    'background':[/^#[0-9a-f]{3,8}$/i,/^[a-z]{1,20}$/i],
    'font-family':[/^[a-z0-9 ,"'-]+$/i], 'font-size':[/^\d+(\.\d+)?(px|pt|em|rem|%)$/i],
    'font-weight':[/^(normal|bold|[1-9]00)$/i], 'font-style':[/^(normal|italic)$/i],
    'text-align':[/^(left|center|right|justify)$/i], 'text-decoration':[/^(none|underline|line-through)$/i],
    'line-height':[/^\d+(\.\d+)?(px|em|%)?$/i], 'letter-spacing':[/^-?\d+(\.\d+)?px$/i],
    'width':[/^(auto|\d+(\.\d+)?(px|%))$/i], 'max-width':[/^\d+(\.\d+)?(px|%)$/i], 'height':[/^(auto|\d+(\.\d+)?(px|%))$/i], 'max-height':[/^\d+(\.\d+)?(px|%)$/i],
    'padding':[/^(?:\d+(?:\.\d+)?(?:px|em|%)?\s*){1,4}$/i], 'margin':[/^(?:(?:auto|\d+(?:\.\d+)?(?:px|em|%)?)\s*){1,4}$/i],
    ...Object.fromEntries(['padding-top','padding-right','padding-bottom','padding-left','margin-top','margin-right','margin-bottom','margin-left','border-radius'].map(k=>[k,[/^(auto|\d+(\.\d+)?(px|em|%)?)$/i]])),
    ...Object.fromEntries(['border','border-top','border-bottom','border-left','border-right'].map(k=>[k,[/^(none|0|\d+px (solid|dashed|dotted) (#[0-9a-f]{3,8}|[a-z]{1,20}))$/i]])),
    'border-collapse':[/^(collapse|separate)$/i], 'vertical-align':[/^(top|middle|bottom)$/i], 'display':[/^(block|inline|inline-block|table|table-cell|none)$/i],
    'white-space':[/^(normal|nowrap|pre-wrap)$/i]
  }},
  transformTags:{a:(tagName,attribs)=>({tagName,attribs:{...attribs,...(!/^(https:\/\/|mailto:|tel:)/i.test(attribs.href||'')?{href:''}:{})}}),img:(tagName,attribs)=>({tagName,attribs:{...attribs,...(!/^https:\/\//i.test(attribs.src||'')?{src:''}:{})}})}
 });
}
export function renderHtml(body:string,values:Record<string,string>){return safeHtml(substitute(body,values,true));}
export const starterHtml=`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;font-family:Arial,sans-serif;color:#172033"><tr><td align="center" style="padding:24px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #e2e8f0"><tr><td style="padding:28px;background-color:{{primary_color}};color:#ffffff"><img src="{{logo_url}}" width="130" alt="{{company_name}}" style="max-width:130px;height:auto"><h2>{{company_name}}</h2><p>INVOICE NOTIFICATION</p></td></tr><tr><td style="padding:28px;line-height:1.6"><h1 style="font-size:26px">Your invoice is ready</h1><p>Dear {{client_name}},</p><p>Thank you for choosing {{company_name}}. Please find your invoice attached.</p><table width="100%" cellpadding="10" cellspacing="0" style="background-color:#f8fafc"><tr><td>Invoice number</td><td align="right"><strong>{{invoice_number}}</strong></td></tr><tr><td>Invoice date</td><td align="right">{{invoice_date}}</td></tr><tr><td>Due date</td><td align="right">{{due_date}}</td></tr><tr><td>Total amount</td><td align="right">{{invoice_amount}}</td></tr><tr><td>Amount paid</td><td align="right">{{paid_amount}}</td></tr><tr><td>Outstanding</td><td align="right"><strong>{{outstanding_amount}}</strong></td></tr></table><p>Kind regards,<br>Team {{company_name}}</p></td></tr><tr><td style="padding:22px;background-color:#e2e8f0;font-size:13px;text-align:center">{{company_name}}<br>{{company_email}} · {{company_phone}}<br>{{company_website}}</td></tr></table></td></tr></table>`;
