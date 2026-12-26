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

## Blender

- Use trusted, self-contained scenes and trusted renderers. The host relays the scene and image in memory. The selected computer receives the scene in a temporary directory. The source client writes a temporary file beside the destination, verifies its digest and publishes it without overwriting an existing file. A crash can leave temporary files behind.
- The renderer runs the locally selected Blender application with fixed arguments, factory settings, offline mode and Python auto-execution disabled. These switches do not isolate the application. A project can reference files or direct other outputs outside the working directory. Use a dedicated low-privilege account for rendering. Never accept untrusted projects or enable automatic approval on an untrusted host.
- The folder's write policy applies to the returned image. Allowing a whole writable folder also allows the other supported file operations there. Prefer a dedicated project folder. Always-allow for Blender permits the connected host to render future scenes and receive results whenever sharing is active.

## Multi-agent access

Each unscoped stdio client running as the relay owner can access the same shared devices and job results. Use trusted clients only. The management panel uses a separate authenticated SSH connection. It can create and revoke scoped profiles, inspect results, cancel jobs and end sessions. The --agent option checks an unexpired local profile for each invocation. A profile limits the MCP server instance to live session IDs and its own jobs. It cannot restrict another process running as the same OS or SSH user. The profile ID and exported configuration should be kept private.

Read access includes authorized file contents, browser pages and app inspection. Write access can operate all grants on the selected sessions subject to local consent. Revoking a profile prevents new calls. Cancel previously accepted jobs separately. Never grant untrusted software access to the host account or its registry. Updated Blender workers may retain one temporary scene between adjacent frames of a batch for up to two minutes of idle time. The input digest is checked before reuse. A crash may leave temporary files.

## Agent collaboration

The full host account can inspect all channels, messages and replies. Tasks are stored as local plaintext in collaboration/inbox.db under the registry. Removal deletes channel records. Expired channels are purged on subsequent access. This does not remove backups or data held by model providers. Protect the SSH identity and inbox configuration. Each --inbox process can only claim, check or reply in its own channel. Inbox access can outlive the GUI. Remove the channel to revoke it.

Use trusted agents, installations and project directories. A working directory is not a sandbox. An agent may run its own tools under existing privileges, contact external services and incur costs. ACP approval requests are handled individually. Automatic task acceptance lasts only during the current foreground connection. Lock or suspend ends it. The WorkBuddy credential is held in memory on the client and used only with its local-assistant API. That API targets the account, so avoid sharing it with concurrent conversations. Cancellation cannot undo external execution or recall a message that has already been delivered.

## Packaging

Never publish generated client packages. They contain connection metadata and a public host key. The repository should contain no user choices, browser links, host keys or server addresses. Run the repository checks before pushing. Review third-party notices when distributing packaged applications.
