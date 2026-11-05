//! M6 is read-only: the token POST is the only write in this crate (done-when: the reviewer confirms no order-creation function).

#[test]
fn only_one_post_call_exists_and_no_other_write_verbs() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut posts = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let text = std::fs::read_to_string(&path).unwrap();
        for verb in [
            ".put(",
            ".delete(",
            ".patch(",
            "ureq::post",
            "ureq::put",
            "ureq::delete",
            "Method::POST",
            "Method::PUT",
            "Method::DELETE",
            "Method::PATCH",
            ".run(",
            "send_json",
        ] {
            assert!(!text.contains(verb), "{path:?} uses {verb}");
        }
        posts += text.matches(".post(").count();
        // Order paths must not exist as write targets.
        assert!(
            !text.contains("create_order")
                && !text.contains("cancel_order")
                && !text.contains("replace_order"),
            "{path:?}"
        );
    }
    assert_eq!(posts, 1);
}
