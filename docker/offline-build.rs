// breeze-core 编译期离线校验：内置插件 bundle 已随源码提供，不需要在容器内访问 CDN。
// 由 Dockerfile.server 覆盖原 breeze-core/build.rs（原脚本会从 jsdelivr 刷新资源）。
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let dir = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("assets");
    for name in ["jm-comic.bundle.cjs", "bika-comic.bundle.cjs"] {
        let p = dir.join(name);
        assert!(
            p.is_file() && std::fs::metadata(&p).unwrap().len() > 0,
            "missing builtin plugin bundle: {}",
            p.display()
        );
    }
}
