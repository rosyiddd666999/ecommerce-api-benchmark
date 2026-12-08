use std::collections::HashMap;

#[derive(Clone, Debug)]
pub struct BenchmarkConfig {
    pub port: u16,
    pub database_url: String,
    pub database_pool_size: u32,
    pub shipping_flat_idr: i64,
    pub s3_public_url: String,
    pub stripe_success_base_url: String,
    pub benchmark_mode: bool,
}

impl BenchmarkConfig {
    pub fn from_env() -> Result<Self, String> {
        let map: HashMap<String, String> = std::env::vars().collect();
        Self::from_map(&map)
    }

    pub fn from_map(env: &HashMap<String, String>) -> Result<Self, String> {
        let node_env = env
            .get("NODE_ENV")
            .map(|v| v.trim().to_ascii_lowercase())
            .unwrap_or_else(|| "development".to_string());
        let benchmark_mode = env
            .get("BENCHMARK_MODE")
            .map(|v| v.trim().eq_ignore_ascii_case("true"))
            .unwrap_or(false);

        if node_env == "production" && benchmark_mode {
            return Err(
                "FATAL: BENCHMARK_MODE=true is forbidden when NODE_ENV=production".to_string(),
            );
        }

        let port: u16 = env
            .get("PORT")
            .map(String::as_str)
            .unwrap_or("3000")
            .parse()
            .map_err(|_| "Invalid PORT".to_string())?;
        if port == 0 {
            return Err("Invalid PORT: must be >= 1".to_string());
        }

        let database_pool_size: u32 = env
            .get("DATABASE_POOL_SIZE")
            .map(String::as_str)
            .unwrap_or("10")
            .parse()
            .map_err(|_| "Invalid DATABASE_POOL_SIZE".to_string())?;
        if database_pool_size == 0 {
            return Err("Invalid DATABASE_POOL_SIZE: must be >= 1".to_string());
        }

        let shipping_flat_idr: i64 = env
            .get("SHIPPING_FLAT_IDR")
            .map(String::as_str)
            .unwrap_or("15000")
            .parse()
            .map_err(|_| "Invalid SHIPPING_FLAT_IDR".to_string())?;
        if shipping_flat_idr < 0 {
            return Err("Invalid SHIPPING_FLAT_IDR: must be >= 0".to_string());
        }

        let database_url = env
            .get("DATABASE_URL")
            .cloned()
            .unwrap_or_else(|| "mysql://app:app@127.0.0.1:3306/ecommerce".to_string());
        let s3_public_url = env
            .get("S3_PUBLIC_URL")
            .map(|v| v.trim_end_matches('/').to_string())
            .unwrap_or_else(|| "http://localhost:9000/ecommerce".to_string());
        let raw_success = env
            .get("STRIPE_SUCCESS_URL")
            .map(|v| v.trim_end_matches('/').to_string())
            .unwrap_or_else(|| "http://localhost:3001/checkout/success".to_string());
        let stripe_success_base_url = raw_success
            .strip_suffix("/checkout/success")
            .unwrap_or(&raw_success)
            .to_string();

        Ok(Self {
            port,
            database_url,
            database_pool_size,
            shipping_flat_idr,
            s3_public_url,
            stripe_success_base_url,
            benchmark_mode,
        })
    }
}
