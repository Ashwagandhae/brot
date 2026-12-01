//! implement budget git gc

use std::collections::HashSet;
use std::io::Write;
use std::path::Path;

use anyhow::{Context, Result};
use git2::{Buf, Oid, Repository, TreeWalkMode};

/// enough loose objects to be worth a repack
const LOOSE_THRESHOLD: usize = 256;

/// repacks when enough loose objects have piled up
pub fn maintain_repo(repo_path: &Path) -> Result<()> {
    let repo = Repository::open(repo_path)?;
    if loose_object_count(&repo) < LOOSE_THRESHOLD {
        return Ok(());
    }
    repack(&repo)
}

fn loose_object_count(repo: &Repository) -> usize {
    let objects = repo.path().join("objects");
    let Ok(fanout) = std::fs::read_dir(&objects) else {
        return 0;
    };
    fanout
        .flatten()
        .filter(|dir| {
            let name = dir.file_name();
            name.len() == 2
                && name
                    .to_str()
                    .is_some_and(|n| n.chars().all(|c| c.is_ascii_hexdigit()))
        })
        .filter_map(|dir| std::fs::read_dir(dir.path()).ok())
        .map(|files| files.count())
        .sum()
}

/// packs all reachable loose objects and removes their loose copies;
/// incremental like `git repack` without -a, so already-packed history
/// is never duplicated into new packs
pub fn repack(repo: &Repository) -> Result<()> {
    let objects = repo.path().join("objects");
    let loose_path = |oid: &Oid| {
        let hex = oid.to_string();
        objects.join(&hex[..2]).join(&hex[2..])
    };
    let oids: Vec<Oid> = reachable_oids(repo)?
        .into_iter()
        .filter(|oid| loose_path(oid).exists())
        .collect();
    if oids.is_empty() {
        return Ok(());
    }

    let mut builder = repo.packbuilder()?;
    for oid in &oids {
        builder.insert_object(*oid, None)?;
    }
    let mut buf = Buf::new();
    builder.write_buf(&mut buf)?;

    let odb = repo.odb()?;
    let mut writer = odb.packwriter()?;
    writer.write_all(&buf)?;
    writer.commit()?;

    // only objects just written to the pack are deleted, so loose
    // objects a concurrent commit creates are never touched
    for oid in &oids {
        let _ = std::fs::remove_file(loose_path(oid));
    }
    Ok(())
}

fn reachable_oids(repo: &Repository) -> Result<HashSet<Oid>> {
    let mut oids = HashSet::new();
    let mut walk = repo.revwalk()?;
    walk.push_glob("*")?;
    let _ = walk.push_head();
    for commit_oid in walk {
        let commit_oid = commit_oid?;
        if !oids.insert(commit_oid) {
            continue;
        }
        let tree = repo
            .find_commit(commit_oid)
            .context("reachable commit")?
            .tree()?;
        if oids.insert(tree.id()) {
            tree.walk(TreeWalkMode::PreOrder, |_, entry| {
                oids.insert(entry.id());
                0
            })?;
        }
    }
    Ok(oids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repack_preserves_history_and_removes_loose() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();

        let mut parent: Option<git2::Commit> = None;
        for i in 0..3 {
            std::fs::write(dir.path().join("note.typ"), format!("version {i}")).unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("note.typ")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let parents: Vec<&git2::Commit> = parent.iter().collect();
            let oid = repo
                .commit(Some("HEAD"), &sig, &sig, &format!("c{i}"), &tree, &parents)
                .unwrap();
            parent = Some(repo.find_commit(oid).unwrap());
        }

        assert!(loose_object_count(&repo) > 0);
        repack(&repo).unwrap();
        assert_eq!(loose_object_count(&repo), 0);

        // a second repack with nothing loose must not add another pack
        let pack_dir = repo.path().join("objects/pack");
        let packs = || std::fs::read_dir(&pack_dir).unwrap().count();
        let before = packs();
        repack(&repo).unwrap();
        assert_eq!(packs(), before);

        // everything still reachable through a fresh handle
        let reopened = Repository::open(dir.path()).unwrap();
        let mut walk = reopened.revwalk().unwrap();
        walk.push_head().unwrap();
        let commits: Vec<_> = walk.collect::<Result<_, _>>().unwrap();
        assert_eq!(commits.len(), 3);
        for oid in commits {
            let commit = reopened.find_commit(oid).unwrap();
            let tree = commit.tree().unwrap();
            let entry = tree.get_name("note.typ").unwrap();
            reopened.find_blob(entry.id()).unwrap();
        }
    }
}
