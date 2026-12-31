; Ferme proprement Eschool.exe avant copie des fichiers (upgrade/update).
; WM_CLOSE puis taskkill /F en secours, plusieurs tentatives.
!macro customInit
  DetailPrint "Fermeture de Eschool.exe avant installation..."
  nsExec::ExecToLog 'taskkill /IM Eschool.exe'
  Sleep 3000
  nsExec::ExecToLog 'taskkill /F /IM Eschool.exe'
  Sleep 2000
  nsExec::ExecToLog 'taskkill /IM Eschool.exe'
  Sleep 2000
  nsExec::ExecToLog 'taskkill /F /IM Eschool.exe'
  Sleep 2000
  nsExec::ExecToLog 'taskkill /F /IM Eschool.exe'
  Sleep 1000
!macroend
