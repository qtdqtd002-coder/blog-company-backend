' poller.vbs — 작업 스케줄러가 부르는 창 숨김 실행기. node poller.mjs 를 콘솔 창 없이 돌리고 끝날 때까지 기다린다.
Set sh = CreateObject("WScript.Shell")
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
WScript.Quit sh.Run("""C:\Program Files\nodejs\node.exe"" """ & here & "\poller.mjs""", 0, True)
