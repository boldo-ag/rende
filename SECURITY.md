# Security

## Report a problem

Do not open a public issue. On GitHub, open the **Security** tab of this repository and choose **Report a
vulnerability**. Only the maintainers see it. Say what you did, what happened, and which version you have
(`sudo rende version`).

Only the latest version gets fixes. To update: `sudo rende update`.

## What to know before you open your farm

- **An admin can run programs on your machines.** Recipes are commands, and test and save are for admins only. Make
  someone an admin only if you would give them a terminal on those machines.
- **Artists send scenes, and a scene can carry scripts.** Cinema 4D and Blender files can hold Python. Invite only
  people you trust, and keep the render machines away from your sensitive files.
- **Keep `/opt/rende/.env` private.** It holds the password of the database and the keys of the storage and the clouds.
- **A machine token works for one machine.** If it leaks, make a new one in Machines: the old one stops.
