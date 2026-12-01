## Summary
<!-- Describe what this PR changes and why. -->

## Type of Change
- [ ] Filter list / YouTube data update (`lists/*.txt`, `rules/*.json`)
- [ ] Bug fix
- [ ] Feature / cross-browser improvement
- [ ] Documentation / tests

## Checklist
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes (and new tests added where appropriate)
- [ ] `NODE_ENV=production npm run build:all` succeeds for Chromium, Firefox, and Safari
- [ ] Zero telemetry, zero remote code execution, and no unnecessary new permissions
- [ ] Feature detection used instead of browser/UA sniffing
- [ ] `src/youtube/youtube-main.ts` remains free of extension APIs
