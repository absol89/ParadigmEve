using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
class PinHandles {
 [StructLayout(LayoutKind.Sequential)] struct Info {
  public uint attr;
  public System.Runtime.InteropServices.ComTypes.FILETIME c,a,w;
  public uint volume, sizeHi, sizeLo, links, inodeHi, inodeLo;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder name,uint size,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)]
 static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 const uint ReadAttributes=0x80, ReadData=0x1, ShareRead=1, ShareWrite=2, OpenExisting=3;
 const uint BackupSemantics=0x02000000, OpenReparsePoint=0x00200000, Reparse=0x400, DirectoryBit=0x10;
 static SafeFileHandle Lock(string token,string expected) {
  if(expected.Length<3 || expected[1]!=':' || expected[2]!='\\' || !String.Equals(Path.GetFullPath(expected),expected,StringComparison.OrdinalIgnoreCase))
   throw new Exception("Path is not a canonical local absolute path");
  bool dir=token=="D";
  if(!dir && token!="F")throw new Exception("Invalid token");
  SafeFileHandle h=CreateFileW(expected,ReadAttributes|(dir?0:ReadData),
    ShareRead|(dir?ShareWrite:0),IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparsePoint,IntPtr.Zero);
  if(h.IsInvalid){var e=Marshal.GetLastWin32Error();h.Dispose();throw new Exception("Open denied "+e);}
  try{
   Info info;
   if(!GetFileInformationByHandle(h,out info)||(info.attr&Reparse)!=0||((info.attr&DirectoryBit)!=0)!=dir||(!dir&&info.links!=1))throw new Exception("Unexpected type, reparse point or multiple links");
   var sb=new StringBuilder(32768);
   uint n=GetFinalPathNameByHandleW(h,sb,(uint)sb.Capacity,0);
   if(n==0||n>=sb.Capacity||!String.Equals(sb.ToString(),@"\\?\"+expected,StringComparison.OrdinalIgnoreCase))
    throw new Exception("Handle path did not equal the bound path");
   return h;
  }catch{h.Dispose();throw;}
 }
 static int Main(string[] args) {
  var handles=new List<SafeFileHandle>();
  try {
   if(args.Length!=1)throw new Exception("One local host-only lock manifest required");
   string[] rows=File.ReadAllLines(args[0]);
   if(rows.Length<1||rows.Length>420)throw new Exception("Manifest bound exceeded");
   foreach(string s in rows){
    if(s.Length<4||s[1]!='|')throw new Exception("Invalid manifest row");
    handles.Add(Lock(s.Substring(0,1),s.Substring(2)));
   }
   Console.WriteLine("PINNED");
   Console.ReadLine();
   return 0;
  }catch(Exception e){Console.Error.WriteLine(e.Message);return 1;}
  finally{for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();}
 }
}
