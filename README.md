<div align="center">

<img src="docs/images/banner.svg" width="180" alt="CodeMap">

# CodeMap

### Your codebase, in focus.

**Understand repositories visually. Explore dependencies.
Ask questions about your code. Turn GitHub issues into reviewed pull requests.**

[Explore Repository](https://github.com/harry37725/CodeMap)
· [Report a Bug](https://github.com/harry37725/CodeMap/issues)

</div>

---

## See the whole codebase, not just individual files

CodeMap is a repository intelligence workspace that transforms
a GitHub repository into an explorable map of its files,
dependencies, and architectural relationships.

Instead of navigating through hundreds of files manually,
CodeMap helps developers understand how their codebase works.

### What CodeMap offers

- Interactive repository dependency graphs.
- File centrality and dependency analysis.
- Visual exploration of code architecture.
- AI-powered codebase chat and semantic search.
- Automated technical onboarding documentation.
- GitHub issue investigation and resolution.
- Guided fixes, forks, and pull requests with human approval.
- Repository analysis history.

---

## 1. Repository Dashboard

Start from one workspace to analyze repositories and
access previous analyses.

![CodeMap Dashboard](docs/images/dashboard.png)

### Codebase Analysis

Enter a GitHub repository URL to analyze its structure
and generate a dependency graph.

### Analysis History

Return to previously analyzed repositories without
having to start from scratch.

---

## 2. File Intelligence and Centrality

Understand which files are important to your architecture.

![File Centrality](docs/images/files-centrality.png)

CodeMap provides:

- File paths.
- Centrality scores.
- Number of files depending on each file.
- Number of dependencies used by each file.
- Sortable architectural rankings.

Centrality helps identify structurally important files
and components that may have a wider impact when modified.

---

## 3. Interactive Dependency Graph

Explore your repository visually.

### Repository Overview

![Dependency Overview](docs/images/graph-overview.png)

The dependency graph provides a visual representation
of relationships between files.

Use it to:

- Discover architectural clusters.
- Understand module relationships.
- Identify highly connected files.
- Explore dependencies across the repository.

### Focused Dependency Exploration

![Focused Dependency Graph](docs/images/graph-focus.png)

Select a file to explore its surrounding dependency network.

Understand which files use it and which components
it depends on.

This makes investigating unfamiliar code much easier.

---

## 4. AI-Powered Codebase Chat

Ask questions about your analyzed repository.

CodeMap combines structural dependency information
with semantic search and conversational exploration.

Use it to investigate unfamiliar modules, understand
relationships, and locate relevant code.

---

## 5. Automated Onboarding Documentation

Understanding an unfamiliar repository takes time.

CodeMap can generate an onboarding document that
explains the project's architecture and important files.

![Generated Onboarding Documentation](docs/images/onboarding-doc.png)

The generated documentation can include:

- Project overview.
- Architectural components.
- Important source files.
- File responsibilities.
- Dependency and centrality information.

Useful for new developers, research projects,
and understanding existing codebases.

---

## 6. GitHub Issue Solver

Go beyond codebase visualization.

CodeMap provides a guided workflow for investigating
GitHub issues and preparing potential solutions.

### Six-stage workflow

<div align="center">

![Issue Solver Workflow](docs/images/zoom-steps.png)

</div>

**1. Repository**

Provide the GitHub repository.

**2. Issue**

Select or describe the issue to solve.

**3. Locate**

Identify relevant files and code paths.

**4. Fix**

Prepare a proposed solution.

**5. Fork**

Work in a fork of the repository.

**6. Pull Request**

Prepare a pull request for review.

### Issue Solver Interface

![Issue Solver](docs/images/issue-solver.png)

### Review Actions

![Issue Solver Actions](docs/images/zoom-actions.png)

### Prioritization and Ranking

![Issue Solver Ranking](docs/images/zoom-ranking.png)

**Human approval remains central to the workflow.**

CodeMap assists with investigation and implementation,
while the user approves progression through each stage.

---

## 7. Account and Repository History

CodeMap provides an account-based workspace
for accessing repository analysis history.

![CodeMap Sign In](docs/images/sign-in.png)

---

## How CodeMap Fits into Development

```text
        GitHub Repository
                |
                v
        Codebase Analysis
                |
       +--------+--------+
       |        |        |
       v        v        v
     Files    Graph   Onboarding
       |        |        |
       +--------+--------+
                |
                v
          Chat & Search
                |
                v
       Understand Codebase
                |
                v
          GitHub Issue
                |
                v
        Locate Relevant Code
                |
                v
           Propose Fix
                |
                v
          Fork Repository
                |
                v
         Create Pull Request
                |
                v
          Human Review
```

---

## Getting Started

Visit the repository:

**https://github.com/harry37725/CodeMap**

Refer to the repository documentation for setup,
configuration, and development instructions.

---

## Contributing

Contributions, bug reports, and feature suggestions
are welcome.

- Explore existing GitHub issues.
- Report bugs.
- Suggest improvements.
- Submit pull requests.

[GitHub Issues](https://github.com/harry37725/CodeMap/issues)

---

## License

See the [LICENSE](LICENSE) file for licensing information.

---

<div align="center">

### CodeMap

**See the structure. Understand the connections.
Move from issue to solution.**

</div>
