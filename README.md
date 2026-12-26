<div align="center">
 
<img src="docs/images/banner.svg" alt="CodeMap: your codebase, in focus" width="100%">
 
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-1C1C1C?logo=supabase&logoColor=3ECF8E)
![pgvector](https://img.shields.io/badge/pgvector-4169E1?logo=postgresql&logoColor=white)
![Groq](https://img.shields.io/badge/LLM-Groq-F55036)
 
**[Product Tour](#product-tour)** · **[How It Works](#how-it-works)** · **[Tech Stack](#tech-stack)** · **[Getting Started](#getting-started)**
 
</div>
 
---
 
CodeMap turns a GitHub repository into a ranked dependency graph, an onboarding guide and a codebase-aware chat. Its Issue Solver then takes a bug all the way to a pull request, with you approving every step.
 
## Product Tour
 
<p align="center"><a href="#-sign-in">Sign In</a> · <a href="#-dashboard">Dashboard</a> · <a href="#-files-view">Files</a> · <a href="#-graph-view">Graph</a> · <a href="#-onboarding-view">Onboarding</a> · <a href="#-chat-view">Chat</a> · <a href="#-issue-solver-view">Issue Solver</a></p>
 
### 🔐 Sign In
 
Your repository history stays tied to your account.
 
<table>
<tr>
<td width="60%" valign="top">
<h4>Private by account</h4>
<ul><li>Email and password sign-in</li><li>New users can create an account</li><li>Analysis history is private</li></ul>
</td>
<td width="40%" valign="middle"><img src="docs/images/sign-in.png" alt="Sign-in screen" width="100%"></td>
</tr>
</table>
 
<p align="right"><a href="#product-tour">↑ Back to tour</a></p>
 
---
 
### 🏠 Dashboard
 
Two entry points, one place for past work.
 
<p align="center"><img src="docs/images/zoom-actions.png" alt="Codebase Analysis and Issue Solver cards" width="100%"></p>
 
| Codebase Analysis | Issue Solver |
|:--|:--|
| Build a dependency graph, then explore with chat and semantic search | Go from a bug to a pull request with approval at each step |
 
<details>
<summary><b>See the full dashboard with history</b></summary>
<br>
 
<p align="center"><img src="docs/images/dashboard.png" alt="Full dashboard" width="100%"></p>
 
</details>
 
<p align="right"><a href="#product-tour">↑ Back to tour</a></p>
 
---
 
### 📊 Files View
 
Which files matter most?
 
<p align="center"><img src="docs/images/zoom-ranking.png" alt="Top files ranked by centrality" width="100%"></p>
 
> **Why PageRank?** `replay_buffer.py` has only **1** dependent but ranks almost level with `ddqn_agent.py`, which has **9**, because its one importer is that highly ranked file.
 
<details>
<summary><b>See the full file table</b></summary>
<br>
 
<p align="center"><img src="docs/images/files-centrality.png" alt="Full file table" width="100%"></p>
 
</details>
 
<p align="right"><a href="#product-tour">↑ Back to tour</a></p>
 
---
 
### 🕸️ Graph View
 
What depends on what?
 
<table>
<tr>
<td width="62%" valign="middle"><img src="docs/images/graph-overview.png" alt="Dependency overview" width="100%"></td>
<td width="38%" valign="top">
<h4>Overview mode</h4>
<ul><li>Repository structure as a graph</li><li>Zoom controls</li><li>Click any file to focus on it</li></ul>
</td>
</tr>
</table>
 
<table>
<tr>
<td width="38%" valign="top">
<h4>Focus mode</h4>
<ul><li>Imports on the left</li><li>Dependents on the right</li><li>Counts for both at the top</li></ul>
</td>
<td width="62%" valign="middle"><img src="docs/images/graph-focus.png" alt="Focused file view" width="100%"></td>
</tr>
</table>
 
<p align="right"><a href="#product-tour">↑ Back to tour</a></p>
 
---
 
### 📘 Onboarding View
 
Where should a new engineer start?
 
<table>
<tr>
<td width="62%" valign="middle"><img src="docs/images/onboarding-doc.png" alt="Onboarding document" width="100%"></td>
<td width="38%" valign="top">
<h4>Generated guide</h4>
<ul><li>Project overview</li><li>Key components ordered by centrality</li><li>One-click regeneration</li></ul>
</td>
</tr>
</table>
 
<p align="right"><a href="#product-tour">↑ Back to tour</a></p>
 
---
 
### 💬 Chat View
 
Ask the codebase in plain language.
 
```mermaid
flowchart LR
    Q[Your question] --> S[pgvector search] --> C[Relevant code] --> L[LLM] --> A[Answer]
```
 
<p align="right"><a href="#product-tour">↑ Back to tour</a></p>
 
---
 
### 🔧 Issue Solver View
 
From bug report to pull request, with you in control.
 
<p align="center"><img src="docs/images/zoom-steps.png" alt="Six-step tracker" width="100%"></p>
 
```mermaid
flowchart LR
    A[1. Repo] --> B[2. Issue]
    B --> C["3. Locate (RAG)"]
    C --> D["4. Fix (diff review)"]
    D --> E[5. Fork]
    E --> F[6. PR]
```
 
| Step | What happens |
|
<details>
<summary><b>See the Issue Solver start screen</b></summary>
<br>
 
<p align="center"><img src="docs/images/issue-solver.png" alt="Issue Solver screen" width="100%"></p>
 
</details>
 
---
 
## How It Works
 
```mermaid
flowchart TD
    U[GitHub repository URL] --> I[Ingest files]
    I --> D[Build import graph]
    D --> P[PageRank centrality]
    I --> V[Embeddings in pgvector]
    P --> UI[Files and Graph views]
    P --> O[Onboarding doc generation]
    V --> R[Retrieval]
    R --> C[Chat and Issue Solver]
    O --> L[Groq LLM]
    C --> L
```
 
## Tech Stack
 
| Layer | Technology |
|---|---|
| Frontend | React, TypeScript |
| Backend | Supabase (including Edge Functions) |
| Vector search | pgvector |
| LLM inference | Groq API |
| Ranking | PageRank |
 
## Getting Started
 
<!-- TODO: verify every command and variable name in this section against the repository -->
 
**Prerequisites:** Node.js and npm, the Supabase CLI, a Supabase project and a Groq API key.
 
```bash
git clone https://github.com/harry37725/CodeMap.git
cd CodeMap
npm install
```
 
Create a `.env` file with your Supabase project details:
 
```env
VITE_SUPABASE_URL=your-project-url
VITE_SUPABASE_ANON_KEY=your-anon-key
```
 
Set up the backend:
 
```bash
supabase link --project-ref your-project-ref
supabase db push
supabase secrets set GROQ_API_KEY=your-groq-key
supabase functions deploy
```
 
Start the app:
 
```bash
npm run dev
```
 
## Usage
 
1. Create an account or sign in.
2. Under **Codebase Analysis**, paste a repository URL and select **Start Repo Analysis**.
3. Explore the **Files**, **Onboarding Doc**, **Chat** and **Graph** tabs.
4. To fix a bug, choose **Solve an Issue** and review each step.
 
## Author
 
**Harry Singh**, B.Tech Electrical Engineering, IIT Jodhpur<br>
[GitHub @harry37725](https://github.com/harry37725)
 
