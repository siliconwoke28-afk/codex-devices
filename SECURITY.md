# Security and privacy

Use GitHub's **Security → Report a vulnerability** for private reports. Include the affected version, operating systems and a minimal reproduction with synthetic data. Do not post SSH keys, server addresses, pairing codes, account data, file contents or unredacted logs in an issue.

## Trust boundary

- Connect only to a host and SSH account you trust. The host can read the contents you share. The local client needs existing SSH access to that account. The grant system controls what the host can request from the client. It does not constrain what someone holding the SSH account can do on the host.
- The relay listens on loopback. Keep the host user account, its relay registry and the desktop user's data directory private. Do not proxy the relay or pairing ports onto a network.
- Choose dedicated directories. Hidden files and descendants are in scope. Readonly grants still allow disclosure. Avoid directories modified by untrusted processes. Path and revision checks do not prevent every concurrent filesystem race.
- Apps operate as the local user. A trusted app can access data outside the granted folders. Do not authorize a terminal, script runner or other app that can execute arbitrary commands unless you intend to grant that power.
- Browser automation can use signed-in sessions. Site and port selections control supported actions, not network traffic. A page can submit a form from an ordinary interaction. Treat all content as untrusted and review changes before approval.
- Always-allow settings can be revoked locally. Use a separate SSH alias for each host, even after replacing hardware. An alias can be reassigned. Review grants before changing SSH settings. Stop sharing before replacing a local web service.
- Stop sharing to reject future requests. A running operation may complete and previously returned data cannot be recalled. Sleep interrupts the connection. Only use background, lock and reconnect options when you understand their consequences.

## Packaging

Never publish generated client packages. They contain connection metadata and a public host key. The repository should contain no user choices, browser links, host keys or server addresses. Run the repository checks before pushing. Review third-party notices when distributing packaged applications.
