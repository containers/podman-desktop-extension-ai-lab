# Release notes output template

Use the structure and naming conventions of release posts in `website/blog/`
on the GitHub podman-desktop/podman-desktop repository.
`{{field}}` is a single value to substitute. `{{#list}} ... {{/list}}` means
"repeat the block once per item in `list`, with that item's fields available
inside the block"; skip the block entirely if the list is empty.

If no highlights qualify, omit the introductory highlights sentence and
Release details section. Use MDX comments for image placeholders.
For known issues, use an empty `knownIssueSections` list or a one-item list
whose `issues` field contains the verified issues; omit the section when the
list is empty.

Write the output file with exactly this structure, substituting real values:

```text
---
title: Podman Desktop AI Lab {{version}} Release
description: Podman Desktop AI Lab {{version}} has been released!
slug: podman-desktop-release-ai-lab-{{version}}
authors: [{{username}}]
tags: [podman-desktop, release, extension, ai-lab, ai, llm]
hide_table_of_contents: false
---

Podman Desktop AI Lab {{version}} Release! 🎉

Podman Desktop AI Labv {{version}} is now available. [Click here to download it](https://podman-desktop.io/extensions)!

This release brings exciting new features and improvements:

{{#highlighted}}
- **{{title}}**: {{shortDesc}}
{{/highlighted}}

{/* truncate */}

---

## Release details

{{#highlighted}}
### {{title}}

{/* Place for image */}

{{longDesc}}

{{/highlighted}}

{{#knownIssueSections}}
### Known issues

{{#issues}}
- **{{title}}**: {{description}} ([#{{number}}]({{link}}))
{{/issues}}
{{/knownIssueSections}}

---

## Community thank you

🎉 We’d like to say a big thank you to everyone who helped to make Podman Desktop AI Lab even better. In this
release we received pull requests from the following people:

{{#firstTimeContributors}}
- [{{author.username}}]({{author.link}}) in [{{title}}]({{link}})

{{/firstTimeContributors}}

---

## Final notes

See the complete lists of [closed issues](https://github.com/containers/podman-desktop-extension-ai-lab/issues?q=is%3Aissue+is%3Aclosed+milestone%3A{{milestone}}) and [merged pull requests](https://github.com/containers/podman-desktop-extension-ai-lab/pulls?q=is%3Amerged+milestone%3A{{milestone}}) in this release.


## Detailed release changelog
{{#changelog}}

### {{category}}
{{#prs}}
- {{title}} by @{{author.username}} [#{{number}}]({{link}})
{{/prs}}
{{/changelog}}
```
