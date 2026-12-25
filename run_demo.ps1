Write-Host "=== 1. Compiling scene with TypeScript ===" -ForegroundColor Cyan
Push-Location compiler
npx tsx pxl-compiler.ts
if ($LASTEXITCODE -ne 0) { Pop-Location; exit 1 }
Copy-Item scene.pxlb ..\decoder-wasm\scene.pxlb -Force
Pop-Location

Write-Host "`n=== 2. Decoding scene.pxlb with Rust ===" -ForegroundColor Cyan
Push-Location decoder-wasm
cargo run --quiet
Pop-Location
