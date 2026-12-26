# Add a renderer

A renderer is a **recipe**: a small YAML file that says how to find a program on a machine, how to render a frame with
it, and how to read its log. The ones that come with Rende are in [recipes/](../recipes).

You do not have to write it by hand. Claude can do it with you.

## With Claude

1. In the panel, open the menu of your avatar and choose **Use Rende in Claude**. Create a token and run the command it
   shows, in a terminal with Claude Code. You must be an admin.
2. Ask, for example: *"Add V-Ray for Blender to my Rende farm. Test it on TOWER-01."*

Claude reads the guide of the recipes, writes the file, checks it, renders a test frame on the machine you chose and
shows you the picture. A new recipe starts **off**, and a new version of one that is on needs a test that passed.

## By hand

In **Renderers**, choose a recipe and read it, or import a file. The editor points at each mistake by line.
**Test** renders one frame on a machine, between its jobs.

The smallest recipe that works:

```yaml
id: my-renderer
name: My renderer
version: 1
adapter: command
scene: [".blend"]

detect:
  executable:
    linux: ["/opt/my-renderer/render"]
  version:
    command: ["{exe}", "--version"]
    match: '(\d+\.\d+\.\d+)'

render:
  command: ["{exe}", "{scene}", "--frame", "{frame}", "--output", "{out_dir}/{out_base}{frame}.png"]

log:
  frame_done: 'Saved: '
  error: ['Error: ']

outputs: "{out_dir}/{out_base}*"
```

## Turn it on

A recipe has two switches, and both must be on:

- **Who can use it**, in **Renderers**: Off, Admins or Everyone.
- **Which machines run it**, on the page of each machine.

To install it on cloud machines too, add an `install.linux` script to the recipe.

**A recipe runs commands on your machines.** Import only the ones you have read.
