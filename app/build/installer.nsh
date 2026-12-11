; SantanaPC — dodatki do instalatora NSIS (electron-builder).
; Odinstalowanie usuwa zadanie autostartu z Harmonogramu zadań (tworzy je aplikacja, gdy włączysz „Start z Windows”).

!macro customUnInstall
  nsExec::Exec 'schtasks.exe /Delete /TN "SantanaPC" /F'
!macroend
