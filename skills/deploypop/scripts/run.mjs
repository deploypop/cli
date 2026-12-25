// Resolve relative to the installed package even when the skill is symlinked.
if (!['preview', 'agent', 'status'].includes(process.argv[2])) {
  console.error('Expected preview, agent or status.')
  process.exitCode = 1
} else {
  await import('../../../bin/deploypop.js')
}
