//! Casca desktop do StructCraft.
//!
//! Escolhe a pasta (argumento ou seletor nativo), sobe `structcraft ui` como processo filho
//! (Node 22+ precisa estar instalado) e mostra a interface numa janela nativa.
//! Toda a análise continua no núcleo TypeScript: este arquivo só orquestra.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

struct Backend(Mutex<Option<Child>>);

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Backend(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            let arg = std::env::args().nth(1);
            std::thread::spawn(move || launch(handle, arg));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("falha ao iniciar o StructCraft");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_backend(handle);
        }
    });
}

fn launch(handle: AppHandle, arg: Option<String>) {
    let target = match arg {
        Some(path) => Some(PathBuf::from(path)),
        None => handle
            .dialog()
            .file()
            .set_title("Escolha a pasta do repositório ou do workspace")
            .blocking_pick_folder()
            .and_then(|p| p.into_path().ok()),
    };
    let Some(target) = target else {
        handle.exit(0);
        return;
    };

    match start_backend(&handle, &target) {
        Ok((child, url)) => {
            if let Some(state) = handle.try_state::<Backend>() {
                *state.0.lock().unwrap() = Some(child);
            }
            let title = format!(
                "{} — StructCraft",
                target.file_name().and_then(|n| n.to_str()).unwrap_or("workspace")
            );
            let parsed = url.parse().expect("URL do servidor local inválida");
            if let Err(err) = WebviewWindowBuilder::new(&handle, "main", WebviewUrl::External(parsed))
                .title(title)
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .build()
            {
                fail(&handle, &format!("Não foi possível abrir a janela: {err}"));
            }
        }
        Err(message) => fail(&handle, &message),
    }
}

/// Localiza o CLI: variável STRUCTCRAFT_CLI, recursos empacotados ou `structcraft` no PATH.
fn cli_command(handle: &AppHandle) -> Command {
    if let Ok(cli) = std::env::var("STRUCTCRAFT_CLI") {
        let mut cmd = Command::new("node");
        cmd.arg(cli);
        return cmd;
    }
    if let Ok(dir) = handle.path().resource_dir() {
        let bundled = dir.join("structcraft").join("dist").join("cli").join("main.mjs");
        if bundled.exists() {
            let mut cmd = Command::new("node");
            cmd.arg(bundled);
            return cmd;
        }
    }
    Command::new(if cfg!(windows) { "structcraft.cmd" } else { "structcraft" })
}

fn start_backend(handle: &AppHandle, target: &PathBuf) -> Result<(Child, String), String> {
    let mut command = cli_command(handle);
    // No Windows, um app gráfico que inicia um programa de console abre uma janela preta do node.exe.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .arg("ui")
        .arg(target)
        .args(["--port", "0", "--no-open", "--exit-with-stdin"])
        // O stdin fica aberto enquanto o app viver; se o app morrer (até por SIGKILL), o filho encerra.
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Não foi possível iniciar o structcraft (o Node 22+ está instalado?): {e}"))?;

    // Guarda as últimas linhas de erro do CLI para mostrar na mensagem se ele falhar.
    let errors: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    if let Some(stderr) = child.stderr.take() {
        let sink = Arc::clone(&errors);
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let mut lines = sink.lock().unwrap();
                lines.push(line);
                if lines.len() > 12 {
                    lines.remove(0);
                }
            }
        });
    }

    let stdout = child.stdout.take().ok_or("Sem saída do structcraft")?;
    for line in BufReader::new(stdout).lines() {
        let line = line.map_err(|e| e.to_string())?;
        if let Some(start) = line.find("http://127.0.0.1:") {
            let url = line[start..].split_whitespace().next().unwrap_or_default().to_string();
            return Ok((child, url));
        }
    }
    let status = child.wait().map(|s| s.to_string()).unwrap_or_default();
    std::thread::sleep(std::time::Duration::from_millis(200));
    let detail = errors.lock().unwrap().join("\n");
    Err(format!(
        "O structcraft encerrou antes de abrir a interface ({status}).\n\n{}",
        if detail.trim().is_empty() { "Rode `structcraft ui <pasta>` no terminal para ver o erro.".to_string() } else { detail }
    ))
}

fn stop_backend(handle: &AppHandle) {
    if let Some(state) = handle.try_state::<Backend>() {
        if let Some(mut child) = state.0.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn fail(handle: &AppHandle, message: &str) {
    handle
        .dialog()
        .message(message)
        .title("StructCraft")
        .kind(MessageDialogKind::Error)
        .blocking_show();
    handle.exit(1);
}
