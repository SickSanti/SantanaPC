' Uruchamia SantanaPC w trybie deweloperskim bez okna konsoli.
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "D:\SantanaPC\app"
sh.Run "cmd /c npm run dev", 0, False
