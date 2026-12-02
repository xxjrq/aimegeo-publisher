'use strict';

/** POSIX removes an unquoted backslash-newline before tokenization. Only this
 * narrow curl form is mapped; no quote, argument or command operator is edited. */
function mapShellContinuation(code) {
  if(typeof code!=='string'||!/^curl[ \t]/.test(code))return null
  let quote='',out='',removed=0
  const source=code.replace(/\r\n/g,'\n').replace(/\n$/,'')
  for(let i=0;i<source.length;i++){
    const char=source[i]
    if(char==='\n')return null
    if(quote==="'"){out+=char;if(char==="'")quote='';continue}
    if(char==='`'||char==='$'&&source[i+1]==='(')return null
    if(quote==='"'){
      if(char==='\\'){if(i+1>=source.length||source[i+1]==='\n')return null;out+=char+source[++i];continue}
      out+=char;if(char==='"')quote='';continue
    }
    if(char==='\\'){
      if(source[i+1]!=='\n')return null
      i++;removed++;continue
    }
    if(/[;|&<>]/.test(char))return null
    if(char==="'"||char==='"')quote=char
    out+=char
  }
  return !quote&&removed>0&&out&&!/[\r\n]/.test(out)?out:null
}

/** Normalize only shell word separators; quoted argument bytes stay exact. */
function canonicalizeShellWords(text) {
  if(typeof text!=='string'||!/^curl[ \t]/.test(text)||/[\r\n]/.test(text))return null
  let quote='',out='',space=false
  for(let i=0;i<text.length;i++){
    const char=text[i]
    if(quote==="'"){out+=char;if(char==="'")quote='';continue}
    if(char==='`'||char==='$'&&text[i+1]==='(')return null
    if(quote==='"'){
      if(char==='\\'){if(i+1>=text.length)return null;out+=char+text[++i];continue}
      out+=char;if(char==='"')quote='';continue
    }
    if(char===' '||char==='\t'){space=true;continue}
    if(char==='\\'||/[;|&<>]/.test(char))return null
    if(space&&out)out+=' ';space=false
    if(char==="'"||char==='"')quote=char
    out+=char
  }
  return quote?null:out
}

module.exports = {mapShellContinuation, canonicalizeShellWords};
