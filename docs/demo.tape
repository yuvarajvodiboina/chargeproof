# Reproducible terminal demo for Chargeproof using charmbracelet/vhs.
# Regenerate from the repository root after `pnpm build`:
#   vhs docs/demo.tape

Output docs/demo.gif

Set Shell "zsh"
Set FontSize 13
Set Width 1380
Set Height 820
Set Padding 24
Set TypingSpeed 28ms
Set Theme "Catppuccin Mocha"

Hide
Type "setopt INTERACTIVE_COMMENTS"
Enter
Type "export PADDLE_WEBHOOK_SECRET=pdl_ntfset_demo_secret PADDLE_SANDBOX_API_KEY=pdl_sdbx_apikey_demo_offline CHARGEPROOF_PADDLE_API_URL=http://127.0.0.1:14380 NODE_ENV=test FORCE_COLOR=1"
Enter
Type 'chargeproof() { node "$PWD/packages/cli/dist/bin.js" "$@"; }'
Enter
Type 'PROMPT="%F{cyan}chargeproof%f %F{white}$%f "'
Enter
Type '(cd examples/nextjs-demo && exec ./node_modules/.bin/next start -p 3100) >/tmp/chargeproof-vhs-app.log 2>&1 & APP_PID=$!'
Enter
Type 'until curl -sf http://localhost:3100/checkout >/dev/null 2>&1; do sleep 0.2; done'
Enter
Sleep 2.5s
Type "clear"
Enter
Sleep 400ms
Show

Type "# 1. Stress-test the buggy handler (no idempotency, trusts event order)"
Enter
Sleep 300ms
Type "chargeproof test --compact -c examples/nextjs-demo/.chargeproof.json -e http://localhost:3100/api/webhooks/buggy --seed 20261219"
Sleep 350ms
Enter
Wait+Screen /Chargeproof CI suite/
Sleep 2.5s

Type "# 2. Re-run the exact same seeded suite against the fixed handler"
Enter
Sleep 300ms
Type "chargeproof test --compact -c examples/nextjs-demo/.chargeproof.json -e http://localhost:3100/api/webhooks/fixed --seed 20261219"
Sleep 350ms
Enter
Wait+Screen /6\/6 passed/
Sleep 3.5s

Hide
Type 'kill $APP_PID 2>/dev/null || true; rm -f examples/nextjs-demo/chargeproof-demo.sqlite /tmp/chargeproof-vhs-app.log'
Enter
Sleep 500ms
