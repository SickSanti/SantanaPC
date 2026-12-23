; SantanaPC — dodatki do instalatora NSIS (electron-builder).
; Odinstalowanie usuwa zadanie autostartu z Harmonogramu zadań (tworzy je aplikacja, gdy włączysz „Start z Windows”).
; Przy aktualizacji (nowy instalator uruchamia deinstalator starej wersji) zadanie zostaje.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec 'schtasks.exe /Delete /TN "SantanaPC" /F'
    DeleteRegKey HKCU "Software\Classes\santanapc"
  ${endIf}
!macroend
