fn main() {
    // On stable Rust sqlx tracks the files it embeds. Also invalidate the
    // host when a new migration appears in the service directory.
    println!("cargo::rerun-if-changed=../service/migrations");
}
