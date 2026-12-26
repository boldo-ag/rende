# Add a machine

A machine is a computer with NVIDIA GPUs that renders for the farm. It needs no open port: the agent on it calls the
server.

## 1. Get a token

In the panel, open **Machines › Add machine**, give it a name (`TOWER-01`) and choose **Tower**. Copy the token: it is
shown only once.

## 2. Install the agent

**Linux** (Ubuntu 22.04, with the NVIDIA driver already installed):

```bash
wget -qO- https://render.example.com/install/linux | sudo bash
```

Use the address of your farm. It asks for the token and which renderers to install. For Cinema 4D, it asks you to accept
the terms of Maxon and to sign in to the account that has the license.

The installer also holds the NVIDIA driver and the kernel at the version they have. An automatic update of the driver
stops the GPUs until the next restart.

**Windows** (install Cinema 4D with Redshift, or Blender, first): open PowerShell **as administrator** and run:

```powershell
irm https://render.example.com/install/windows | iex
```

## 3. Check it

In **Machines**, it shows as online. Open its page to see the GPUs, the temperature and the renderers it found, each
with a switch. Turn **Takes jobs** on, and it starts to render.

## A machine in the cloud

With a cloud key on the server ([Extras](install.md#extras)), choose **Cloud** in **Add machine**. Pick the GPU and the
renderers. Rende shows the price per hour, sets the machine up in about 5 minutes and shuts it down after 15 minutes
with nothing to render. **You pay the cloud provider while it is on.**

### Licenses in the cloud

This is a summary, not legal advice. Read the terms, and ask Maxon before you render in the cloud or on a computer that
belongs to someone else.

- **Maxon.** On Linux and in the cloud, Rende uses one regular Cinema 4D license per machine. It does not support Command
  Line licenses yet. A tower keeps its license; a cloud machine gives it back when it shuts down. The
  [terms of Maxon](https://www.maxon.net/en/legal/eula) limit where, by whom and how often a license moves between
  machines, and restrict selling rendering as a service.
- **NVIDIA.** The [license of the GeForce driver](https://www.nvidia.com/en-us/drivers/geforce-license/) limits the use of
  GeForce cards, such as the RTX 4090 and 5090, in data centers.
- **The clouds.** Use your own Massed Compute or Shadeform account, and follow their terms.

## Remove or update

- **Update:** the **Update agent** button on the page of the machine.
- **Restart:** the **Restart machine** button.
- **Remove:** turn it off in **Machines**, then delete it.
