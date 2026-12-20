//! Decode user answers in form order. Validation, fallback decisions and
//! provider-specific wire formats belong to the caller.

use serde_json::Value;

pub fn extract_answer_lists(updated_input: &Value) -> Option<Vec<Vec<String>>> {
    let answers = updated_input.get("answers")?;
    decode_answer_lists(answers, &extract_question_labels(updated_input))
}

pub(super) fn answer_group(value: &Value) -> Vec<String> {
    match value {
        Value::String(answer) => vec![answer.clone()],
        Value::Array(values) => values
            .iter()
            .filter_map(Value::as_str)
            .map(ToOwned::to_owned)
            .collect(),
        _ => Vec::new(),
    }
}

pub(super) fn decode_answer_lists(answers: &Value, labels: &[&str]) -> Option<Vec<Vec<String>>> {
    let object = match answers {
        Value::String(_) => return Some(vec![answer_group(answers)]),
        Value::Array(items) => return Some(items.iter().map(answer_group).collect()),
        Value::Object(object) => object,
        _ => return None,
    };

    // A missing answer must not shift later answers to the wrong question.
    if labels.iter().any(|label| object.contains_key(*label)) {
        let by_text = labels
            .iter()
            .map(|label| object.get(*label).map(answer_group).unwrap_or_default())
            .collect();
        return Some(by_text);
    }

    // Legacy forms use numeric keys, including indices above 9.
    let mut indexed = object
        .iter()
        .filter_map(|(key, value)| {
            let index = key.parse::<usize>().ok()?;
            Some((index, answer_group(value)))
        })
        .collect::<Vec<_>>();
    indexed.sort_by_key(|(index, _)| *index);
    Some(indexed.into_iter().map(|(_, answers)| answers).collect())
}

pub fn format_answers_plain_text(updated_input: &Value) -> Option<String> {
    let answers = updated_input.get("answers")?;
    let questions = extract_question_labels(updated_input);
    let groups = decode_answer_lists(answers, &questions)?;
    Some(format_answer_groups(&questions, &groups))
}

pub(super) fn format_answer_groups(questions: &[&str], answers: &[Vec<String>]) -> String {
    answers
        .iter()
        .enumerate()
        .map(|(index, answer_group)| {
            let answer = answer_group.join(", ");
            match questions.get(index) {
                Some(question) => format!("{question}\nAnswer: {answer}"),
                None => format!("Question {}\nAnswer: {answer}", index + 1),
            }
        })
        .collect::<Vec<String>>()
        .join("\n\n")
}

pub fn format_answers_markdown(updated_input: &Value) -> Option<String> {
    let answers = updated_input.get("answers")?;
    let questions = extract_question_labels(updated_input);
    let answers = decode_answer_lists(answers, &questions)?;

    let formatted = answers
        .iter()
        .enumerate()
        .map(|(index, answer_group)| {
            let question = questions
                .get(index)
                .map(|question| question.to_string())
                .unwrap_or_else(|| format!("Question {}", index + 1));
            format!("*{question}*\n\n**{}**", answer_group.join("\n"))
        })
        .collect::<Vec<String>>()
        .join("\n\n\n\n");

    Some(formatted)
}

pub(super) fn extract_question_labels(updated_input: &Value) -> Vec<&str> {
    updated_input
        .get("questions")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("question").and_then(Value::as_str))
                .collect::<Vec<_>>()
        })
        .filter(|items| !items.is_empty())
        .or_else(|| {
            updated_input
                .get("question")
                .and_then(Value::as_str)
                .map(|question| vec![question])
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{extract_answer_lists, format_answers_markdown, format_answers_plain_text};
    use serde_json::json;

    #[test]
    fn extracts_structured_answer_arrays() {
        let updated_input = json!({
            "questions": [
                { "question": "First?" },
                { "question": "Second?" }
            ],
            "answers": [
                ["Alpha"],
                ["Beta", "Gamma"]
            ]
        });

        assert_eq!(
            extract_answer_lists(&updated_input),
            Some(vec![
                vec!["Alpha".to_string()],
                vec!["Beta".to_string(), "Gamma".to_string()],
            ])
        );
    }

    #[test]
    fn extracts_legacy_object_answers_in_numeric_order() {
        let updated_input = json!({
            "answers": { "10": ["X", "Y"], "2": "Third", "0": "First", "other": "ignored" }
        });

        assert_eq!(
            extract_answer_lists(&updated_input),
            Some(vec![
                vec!["First".into()],
                vec!["Third".into()],
                vec!["X".into(), "Y".into()],
            ])
        );
    }

    #[test]
    fn extracts_single_string_answer() {
        let updated_input = json!({"answers": "Question path"});

        assert_eq!(
            extract_answer_lists(&updated_input),
            Some(vec![vec!["Question path".to_string()]])
        );
    }

    #[test]
    fn label_keys_win_over_indices_and_preserve_missing_slots_in_form_order() {
        let updated_input = json!({
            "questions": [
                { "question": "Targets?" },
                { "question": "Missing?" },
                { "question": "Color?" }
            ],
            "answers": {
                "Color?": "Blue, green",
                "Targets?": ["Alpha", "Beta"],
                "1": "not a fallback for a missing label"
            }
        });

        assert_eq!(
            extract_answer_lists(&updated_input),
            Some(vec![
                vec!["Alpha".into(), "Beta".into()],
                vec![],
                vec!["Blue, green".into()],
            ])
        );
    }

    #[test]
    fn missing_or_invalid_answers_do_not_create_a_user_message() {
        for input in [
            json!({}),
            json!({"answers": null}),
            json!({"answers": false}),
        ] {
            assert_eq!(extract_answer_lists(&input), None);
            assert_eq!(format_answers_plain_text(&input), None);
        }
    }

    #[test]
    fn mixed_groups_keep_their_positions_and_fallback_labels() {
        let input = json!({
            "question": "Only?",
            "answers": ["First", null, ["One", 2, "Three"]]
        });
        assert_eq!(
            format_answers_plain_text(&input).as_deref(),
            Some("Only?\nAnswer: First\n\nQuestion 2\nAnswer: \n\nQuestion 3\nAnswer: One, Three")
        );
    }

    #[test]
    fn formats_answers_for_persistence_and_display() {
        let updated_input = json!({
            "questions": [
                { "question": "First?" },
                { "question": "Second?" }
            ],
            "answers": [
                ["Alpha"],
                ["Beta", "Gamma"]
            ]
        });

        assert_eq!(
            format_answers_plain_text(&updated_input).as_deref(),
            Some("First?\nAnswer: Alpha\n\nSecond?\nAnswer: Beta, Gamma")
        );
        assert_eq!(
            format_answers_markdown(&updated_input).as_deref(),
            Some("*First?*\n\n**Alpha**\n\n\n\n*Second?*\n\n**Beta\nGamma**")
        );
    }
}
