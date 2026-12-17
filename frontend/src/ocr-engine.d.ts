declare module 'tesseract.js-core/tesseract-core-lstm.js' {
  interface Recognizer {
    Init(root:string,language:string,engine:number):number;
    SetPageSegMode(mode:number):void;
    SetImage(pointer:number,width:number,height:number,bytes:number,stride:number):void;
    SetSourceResolution(dpi:number):void;
    GetUTF8Text():string;
    End():void;
  }
  export default function create(options:{wasmBinary:Uint8Array;print:()=>void;printErr:()=>void}):Promise<{
    FS:{writeFile:(path:string,data:Uint8Array)=>void};
    TessBaseAPI:new()=>Recognizer;
    _malloc:(size:number)=>number;
    _free:(pointer:number)=>void;
    HEAPU8:Uint8Array;
    destroy:(api:Recognizer)=>void;
  }>;
}
