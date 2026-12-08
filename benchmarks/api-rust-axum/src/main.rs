use std::{net::SocketAddr, sync::Arc, time::Instant};

use api_rust_axum::{app, config::BenchmarkConfig, store::MySqlBenchmarkStore};

#[tokio::main]
async fn main() {
    let config = BenchmarkConfig::from_env().unwrap_or_else(|err| {
        eprintln!("{err}");
        std::process::exit(1);
    });

    let mysql_store = MySqlBenchmarkStore::connect(
        &config.database_url,
        config.database_pool_size,
        config.s3_public_url.clone(),
        config.stripe_success_base_url.clone(),
    )
    .await
    .unwrap_or_else(|err| {
        eprintln!("Failed to connect MySQL pool: {err}");
        std::process::exit(1);
    });

    let store = Arc::new(mysql_store);
    let state = app::AppState {
        config: config.clone(),
        store: store.clone(),
        started_at: Instant::now(),
    };

    let router = app::build_router(state);
    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|err| {
            eprintln!("Failed to bind {addr}: {err}");
            std::process::exit(1);
        });

    eprintln!(
        "api-rust-axum listening on {} (benchmarkMode={})",
        addr, config.benchmark_mode
    );

    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .unwrap_or_else(|err| {
            eprintln!("Server error: {err}");
        });

    store.close().await;
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sigterm) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sigterm.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}
